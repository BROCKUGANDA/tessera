import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiJson } from '../../lib/firebase';
import { Alert, MetaLine, PageHeader, Skeleton, Surface } from '../../components/ui';

interface AnalyticsData {
  kpis: {
    qualifiedMatches: number;
    activeIntents: number;
    bilateralApprovalRate: number;
    averageSignalAlignment: number;
    medianApprovalHours: number;
    revocationCount: number;
    policyDenials: number;
    agentTaskSuccessRate: number;
  };
  sectorCoverage: Array<{ sector: string; count: number }>;
  lifecycleBreakdown: Array<{ stage: string; count: number }>;
  monthlyTrend: Array<{ month: string; qualified: number; mutual: number; declined: number }>;
  isDemo: boolean;
}

export function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiJson<AnalyticsData>('/api/v1/analytics');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Measurement"
        title="Quality Analytics"
        description="Tessera measures mutual approval quality, policy discipline, and alignment rather than raw message volume or vanity counts."
      />

      {error && <Alert tone="danger">{error}</Alert>}

      {loading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}
        </div>
      ) : (
        <>
          {data.isDemo && (
            <p className="text-xs text-ink-muted">
              Synthetic demonstration telemetry · Prior months reflect illustrative baseline series; current month reflects live sandbox database rows.
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Bilateral approval rate', `${data.kpis.bilateralApprovalRate}%`, 'Mutual intros vs total proposals'],
              ['Avg signal alignment', `${data.kpis.averageSignalAlignment} / 100`, `${data.kpis.qualifiedMatches} qualified matches`],
              ['Agent task success', `${data.kpis.agentTaskSuccessRate}%`, `${data.kpis.policyDenials} policy denials enforced`],
              ['Consent revocations', String(data.kpis.revocationCount), 'Pre-disclosure withdrawals & revokes'],
            ].map(([label, val, sub]) => (
              <Surface key={label} padding="sm" className="space-y-1">
                <p className="text-xs text-ink-muted">{label}</p>
                <p className="font-mono text-2xl font-semibold tabular-nums text-ink">{val}</p>
                <p className="text-[11px] text-ink-muted">{sub}</p>
              </Surface>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Surface className="space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-ink">Qualified matches vs mutual introductions</h2>
                <MetaLine items={['Wine = qualified', 'Champagne = mutual approval', 'Rose = declined']} />
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.monthlyTrend} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--ts-line)" vertical={false} />
                    <XAxis dataKey="month" tick={{ fill: 'var(--ts-ink-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fill: 'var(--ts-ink-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--ts-surface)',
                        borderColor: 'var(--ts-line)',
                        color: 'var(--ts-ink)',
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="qualified" name="Qualified" fill="#4B303B" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="mutual" name="Mutual" fill="#C69B73" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="declined" name="Declined" fill="#C8A0A6" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Surface>

            <Surface className="space-y-4">
              <h2 className="text-sm font-semibold text-ink">Introduction lifecycle distribution</h2>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.lifecycleBreakdown} layout="vertical" margin={{ top: 8, right: 16, left: 20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--ts-line)" horizontal={false} />
                    <XAxis type="number" allowDecimals={false} tick={{ fill: 'var(--ts-ink-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="stage" width={120} tick={{ fill: 'var(--ts-ink-secondary)', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--ts-surface)',
                        borderColor: 'var(--ts-line)',
                        color: 'var(--ts-ink)',
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="count" name="Proposals" fill="#8E623B" radius={[0, 2, 2, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Surface>
          </div>

          <Surface className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Authorized sector coverage</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.sectorCoverage.map((row) => (
                <div key={row.sector} className="flex items-center justify-between border-b border-line py-2 text-xs">
                  <span className="text-ink-secondary">{row.sector}</span>
                  <span className="font-mono font-medium tabular-nums text-ink">{row.count}</span>
                </div>
              ))}
            </div>
          </Surface>
        </>
      )}
    </div>
  );
}
