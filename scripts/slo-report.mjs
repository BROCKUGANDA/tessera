import 'dotenv/config';
import pg from 'pg';

const days = Math.max(1, Math.min(90, Number(process.env['SLO_REPORT_DAYS'] || 30)));
const client = new pg.Client({
  host: process.env['SQL_HOST'],
  port: Number(process.env['SQL_PORT'] || process.env['PGPORT'] || 5432),
  user: process.env['SQL_USER'],
  password: process.env['SQL_PASSWORD'],
  database: process.env['SQL_DB_NAME'],
  ssl: /^(require|verify-ca|verify-full|true)$/i.test(process.env['SQL_SSL'] || '') ? { rejectUnauthorized: false } : undefined,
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
              max(latency_ms)::int as max_latency_ms,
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
    console.log(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          requestedWindowDays: days,
          samples: total,
          healthy,
          failed: Number(row.failed),
          availabilityPercent: availability,
          avgLatencyMs: row.avg_latency_ms === null ? null : Number(row.avg_latency_ms),
          maxLatencyMs: row.max_latency_ms,
          firstSampleAt: row.first_sample_at,
          lastSampleAt: row.last_sample_at,
          coveredDays: Number(row.covered_days || 0),
          baselineComplete: Number(row.covered_days || 0) >= days,
          daily: daily.rows.map((d) => ({ day: d.day, samples: Number(d.samples), healthy: Number(d.healthy), avgLatencyMs: d.avg_latency_ms === null ? null : Number(d.avg_latency_ms) })),
        },
        null,
        2,
      ),
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('SLO report failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
