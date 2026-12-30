import 'dotenv/config';
import pg from 'pg';

const rawDaysSlo = Number(process.env['SLO_REPORT_DAYS'] || 30);
const days = Number.isFinite(rawDaysSlo) ? Math.max(1, Math.min(90, Math.floor(rawDaysSlo))) : 30;
function sslFromEnv() {
  const m = (process.env['SQL_SSL'] || '').trim().toLowerCase();
  if (m === 'require') return { rejectUnauthorized: false };
  if (m === 'verify-ca' || m === 'verify-full') return { rejectUnauthorized: true };
  return false;
}
const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_USER'],
  password: process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl: sslFromEnv(),
  connectionTimeoutMillis: 15_000,
});

async function main() {
  await client.connect();
  try {
    const summary = await client.query(
      `select count(*)::int as samples,
              count(*) filter (where healthy)::int as healthy,
              count(*) filter (where not healthy)::int as failed,
              round(avg(latency_ms)::numeric, 2) as avg_latency_ms,
              round((percentile_cont(0.95) within group (order by latency_ms))::numeric, 2) as p95_latency_ms,
              round((percentile_cont(0.99) within group (order by latency_ms))::numeric, 2) as p99_latency_ms,
              max(latency_ms)::int as max_latency_ms,
              sum(coalesce(((regexp_match(detail, 'http5xx=([0-9]+)'))[1])::int, 0))::int as http5xx_total,
              to_char(min(sampled_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as first_sample_at,
              to_char(max(sampled_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_sample_at,
              extract(epoch from (max(sampled_at) - min(sampled_at)) / 86400)::numeric(10,2) as covered_days
         from service_health_samples
        where sampled_at >= (now() at time zone 'UTC') - ($1 || ' days')::interval`,
      [String(days)],
    );
    const row = summary.rows[0];
    const total = Number(row.samples);
    const healthy = Number(row.healthy);
    const availability = total > 0 ? Number(((healthy / total) * 100).toFixed(3)) : null;
    const daily = await client.query(
      `select to_char(date_trunc('day', sampled_at), 'YYYY-MM-DD') as day,
              count(*)::int as samples,
              count(*) filter (where healthy)::int as healthy,
              round(avg(latency_ms)::numeric, 2) as avg_latency_ms
         from service_health_samples
        where sampled_at >= (now() at time zone 'UTC') - ($1 || ' days')::interval
        group by 1 order by 1`,
      [String(days)],
    );
    const targetAvailability = Number(process.env['SLO_ERROR_BUDGET_TARGET'] || 99.9);
    const latencyTargetMs = process.env['SLO_LATENCY_TARGET_MS'] ? Number(process.env['SLO_LATENCY_TARGET_MS']) : null;
    const p95LatencyMs = row.p95_latency_ms === null ? null : Number(row.p95_latency_ms);
    const p99LatencyMs = row.p99_latency_ms === null ? null : Number(row.p99_latency_ms);
    const http5xxTotal = row.http5xx_total === null ? null : Number(row.http5xx_total);
    const samplerOffWindow = total === 0;
    const availabilityBreach = availability !== null && availability < targetAvailability;
    const latencyBreach =
      latencyTargetMs !== null &&
      ((p95LatencyMs !== null && p95LatencyMs > latencyTargetMs) || (p99LatencyMs !== null && p99LatencyMs > latencyTargetMs));

    // Daily gaps: full window days (up to yesterday, today is partial) with no samples.
    const dayOf = (d) => d.toISOString().slice(0, 10);
    const coveredDaysSet = new Set(daily.rows.map((d) => d.day));
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const gapDays = [];
    const windowStart = new Date(Date.now() - days * 86400000);
    windowStart.setUTCDate(windowStart.getUTCDate() + 1); // first full day inside the window
    for (let probe = windowStart; dayOf(probe) <= dayOf(yesterday); probe.setUTCDate(probe.getUTCDate() + 1)) {
      if (!coveredDaysSet.has(dayOf(probe))) gapDays.push(dayOf(probe));
    }

    const report = {
      generatedAt: new Date().toISOString(),
      requestedWindowDays: days,
      samples: total,
      healthy,
      failed: Number(row.failed),
      availabilityPercent: availability,
      errorBudgetTarget: targetAvailability,
      availabilityBreach,
      avgLatencyMs: row.avg_latency_ms === null ? null : Number(row.avg_latency_ms),
      maxLatencyMs: row.max_latency_ms,
      p95LatencyMs,
      p99LatencyMs,
      latencyTargetMs,
      latencyBreach,
      firstSampleAt: row.first_sample_at,
      lastSampleAt: row.last_sample_at,
      coveredDays: Number(row.covered_days || 0),
      baselineComplete: Number(row.covered_days || 0) >= days,
      samplerOffWindow,
      gapDays,
      gapDayCount: gapDays.length,
      daily: daily.rows.map((d) => ({ day: d.day, samples: Number(d.samples), healthy: Number(d.healthy), avgLatencyMs: d.avg_latency_ms === null ? null : Number(d.avg_latency_ms) })),
    };
    if (http5xxTotal !== null) report.http5xxTotal = http5xxTotal;
    console.log(JSON.stringify(report, null, 2));

    const errors = [];
    if (samplerOffWindow) errors.push('sampler-off window: no service_health_samples in the requested window');
    if (availabilityBreach) errors.push(`availability ${availability}% below error-budget target ${targetAvailability}%`);
    if (latencyBreach) errors.push(`latency p95=${p95LatencyMs}ms / p99=${p99LatencyMs}ms above target ${latencyTargetMs}ms`);
    if (errors.length > 0) {
      for (const message of errors) console.error(`SLO report error: ${message}`);
      process.exitCode = 1;
    }
    if (gapDays.length > 0) console.warn(`SLO report daily gaps (no samples): ${gapDays.join(', ')}`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('SLO report failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
