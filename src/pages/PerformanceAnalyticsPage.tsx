import { useEffect, useState, useCallback } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
} from 'recharts';
import { apiFetch, formatCurrency, formatR } from '../lib/api';
import type { ComputedPerformanceMetrics, EvaluationAnalytics, RouteId } from '../types';

interface PerformanceResponse {
  metrics: ComputedPerformanceMetrics;
  evaluationOutcomes: Array<{ outcome: string; count: number }>;
  analysisDecisions: Array<{ decision: string; count: number }>;
  evaluationAnalytics?: EvaluationAnalytics;
}

interface PerformanceAnalyticsPageProps {
  isDark: boolean;
  onNavigate: (route: RouteId) => void;
}

const RANGES = ['30D', '90D', 'YTD', 'ALL'] as const;

export function PerformanceAnalyticsPage({ isDark, onNavigate }: PerformanceAnalyticsPageProps) {
  const [range, setRange] = useState<(typeof RANGES)[number]>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [data, setData] = useState<PerformanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('range', range);
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      const res = await apiFetch<PerformanceResponse>(`/api/performance?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load performance metrics.');
    } finally {
      setLoading(false);
    }
  }, [range, fromDate, toDate]);

  useEffect(() => {
    load();
  }, [load]);

  const m = data?.metrics;
  const gridColor = isDark ? '#2e2e34' : '#d4d2d6';
  const axisColor = isDark ? '#a1a1aa' : '#525156';
  const bullColor = isDark ? '#4ade80' : '#15803d';
  const bearColor = isDark ? '#f87171' : '#b91c1c';

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      <div className="flex flex-wrap items-end justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Performance Analytics
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Deterministic metrics computed directly from your executed PostgreSQL journal trades and prediction evaluations.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <div className="inline-flex rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface p-0.5">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                  setRange(r);
                }}
                className={`px-gutter-sm py-1 rounded-sm font-label text-label-sm ${
                  range === r && !fromDate && !toDate
                    ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="From date"
            className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            aria-label="To date"
            className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
          />
        </div>
      </div>

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
          {error}
        </div>
      )}

      {/* 8 KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        {[
          { label: 'Net P&L (USD)', value: m ? formatCurrency(m.netPnlUsd) : '—' },
          { label: 'Net R-Multiple', value: m ? formatR(m.netR) : '—' },
          { label: 'Win Rate', value: m && m.winRatePct !== null ? `${m.winRatePct.toFixed(1)}%` : '—' },
          { label: 'Profit Factor', value: m && m.profitFactor !== null ? m.profitFactor.toFixed(2) : '—' },
          { label: 'Expectancy', value: m ? formatR(m.expectancyR) : '—' },
          { label: 'Avg Win / Avg Loss', value: m ? `${formatR(m.avgWinR)} / ${formatR(m.avgLossR)}` : '—' },
          { label: 'Max Drawdown (R)', value: m ? formatR(m.maxDrawdownR) : '—' },
          { label: 'Taken / Total Logged', value: m ? `${m.takenTrades} / ${m.totalRecorded}` : '—' },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-1"
          >
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {kpi.label}
            </span>
            <span className="font-mono text-mono-lg tabular-nums text-light-on-surface dark:text-dark-on-surface">
              {loading ? '...' : kpi.value}
            </span>
          </div>
        ))}
      </section>

      {/* Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
          <h3 className="font-title text-title-lg">Cumulative Equity Curve (USD)</h3>
          {m && m.equityCurve.length > 0 ? (
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={m.equityCurve}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                  <XAxis dataKey="date" tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} />
                  <YAxis tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} tickFormatter={(v) => `$${v}`} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#18181b' : '#ffffff',
                      borderColor: gridColor,
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                    formatter={(val: unknown) => [formatCurrency(Number(val)), 'Cumulative USD']}
                  />
                  <Area type="monotone" dataKey="cumUsd" stroke={bullColor} fill={bullColor} fillOpacity={0.14} strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[260px] flex flex-col items-center justify-center text-center border border-dashed border-light-outline-variant dark:border-dark-outline-variant rounded p-gutter-md gap-2">
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No executed trades in the selected range.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('trading-journal')}
                className="font-label text-label-sm underline"
              >
                Log trades in Trading Journal
              </button>
            </div>
          )}
        </div>

        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
          <h3 className="font-title text-title-lg">Monthly Performance (Net R)</h3>
          {m && m.monthlyPerformance.length > 0 ? (
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={m.monthlyPerformance}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                  <XAxis dataKey="month" tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} />
                  <YAxis tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} tickFormatter={(v) => `${v}R`} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#18181b' : '#ffffff',
                      borderColor: gridColor,
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                    formatter={(val: unknown) => [formatR(Number(val)), 'Net R']}
                  />
                  <Bar dataKey="netR" radius={[4, 4, 0, 0]}>
                    {m.monthlyPerformance.map((entry, idx) => (
                      <Cell key={idx} fill={entry.netR >= 0 ? bullColor : bearColor} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[260px] flex items-center justify-center border border-dashed border-light-outline-variant dark:border-dark-outline-variant rounded font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Monthly breakdown populates once closed trades exist.
            </div>
          )}
        </div>
      </section>

      {/* Setup & Instrument Breakdowns */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
        <div className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-x-auto">
          <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant">
            <h3 className="font-title text-title-lg">By Setup Type</h3>
          </div>
          {m && m.bySetup.length > 0 ? (
            <table className="w-full text-left border-collapse font-body text-body-sm">
              <thead className="bg-light-surface-container-low dark:bg-dark-surface-container-low font-label text-label-sm">
                <tr>
                  <th className="px-gutter-md py-gutter-xs">Setup</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Trades</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Win %</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Net R</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Net USD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant font-mono text-mono-sm tabular-nums">
                {m.bySetup.map((row) => (
                  <tr key={row.setupType}>
                    <td className="px-gutter-md py-gutter-sm font-body">{row.setupType}</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{row.count}</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{row.winRatePct}%</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{formatR(row.netR)}</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{formatCurrency(row.netUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No setup breakdown data yet.
            </div>
          )}
        </div>

        <div className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-x-auto">
          <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant">
            <h3 className="font-title text-title-lg">By Instrument</h3>
          </div>
          {m && m.byInstrument.length > 0 ? (
            <table className="w-full text-left border-collapse font-body text-body-sm">
              <thead className="bg-light-surface-container-low dark:bg-dark-surface-container-low font-label text-label-sm">
                <tr>
                  <th className="px-gutter-md py-gutter-xs">Instrument</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Trades</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Win %</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Net R</th>
                  <th className="px-gutter-md py-gutter-xs text-right">Net USD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant font-mono text-mono-sm tabular-nums">
                {m.byInstrument.map((row) => (
                  <tr key={row.instrument}>
                    <td className="px-gutter-md py-gutter-sm">{row.instrument}</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{row.count}</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{row.winRatePct}%</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{formatR(row.netR)}</td>
                    <td className="px-gutter-md py-gutter-sm text-right">{formatCurrency(row.netUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No instrument breakdown data yet.
            </div>
          )}
        </div>
      </section>

      {/* AI Prediction Accuracy Dashboard (#8) */}
      <section className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
        <div>
          <h3 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
            AI Prediction Accuracy
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Compares locked AI decisions (<code>VALID_SETUP</code>, <code>NO_TRADE</code>, <code>INSUFFICIENT_DATA</code>) against separate post-outcome evaluation records.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md font-mono tabular-nums">
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Evaluated Analyses
            </div>
            <div className="text-mono-lg">{data?.evaluationAnalytics?.totalEvaluated ?? 0}</div>
          </div>
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Valid Setup Hit Rate
            </div>
            <div className="text-mono-lg">
              {data?.evaluationAnalytics?.validSetupHitRatePct !== null &&
              data?.evaluationAnalytics?.validSetupHitRatePct !== undefined
                ? `${data.evaluationAnalytics.validSetupHitRatePct.toFixed(1)}%`
                : '—'}
            </div>
            <div className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {data?.evaluationAnalytics?.validSetupHits ?? 0} hit / {data?.evaluationAnalytics?.validSetupStops ?? 0} stop of {data?.evaluationAnalytics?.validSetupEvaluated ?? 0}
            </div>
          </div>
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Correct No-Trade Rate
            </div>
            <div className="text-mono-lg">
              {data?.evaluationAnalytics?.correctNoTradeRatePct !== null &&
              data?.evaluationAnalytics?.correctNoTradeRatePct !== undefined
                ? `${data.evaluationAnalytics.correctNoTradeRatePct.toFixed(1)}%`
                : '—'}
            </div>
            <div className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {data?.evaluationAnalytics?.correctNoTradeCount ?? 0} of {data?.evaluationAnalytics?.noTradeEvaluated ?? 0} evaluated
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
          <div>
            <h4 className="font-title text-title-md mb-gutter-sm">AI Decisions vs Evaluation Counts</h4>
            {data && data.analysisDecisions.length > 0 ? (
              <div className="h-[220px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.analysisDecisions}>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                    <XAxis dataKey="decision" tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} />
                    <YAxis allowDecimals={false} tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: isDark ? '#18181b' : '#ffffff',
                        borderColor: gridColor,
                        borderRadius: '6px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="count" radius={[4, 4, 0, 0]} fill={axisColor}>
                      {data.analysisDecisions.map((entry, idx) => (
                        <Cell
                          key={idx}
                          fill={
                            entry.decision === 'VALID_SETUP'
                              ? bullColor
                              : entry.decision === 'NO_TRADE'
                                ? axisColor
                                : bearColor
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-[220px] flex items-center justify-center border border-dashed border-light-outline-variant dark:border-dark-outline-variant rounded font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No AI decision records yet.
              </div>
            )}
          </div>

          <div className="space-y-gutter-md">
            <div>
              <h4 className="font-title text-title-md mb-1">By Dataset Split</h4>
              {data?.evaluationAnalytics && data.evaluationAnalytics.byDatasetSplit.length > 0 ? (
                <table className="w-full text-left border-collapse font-mono text-mono-sm">
                  <thead className="bg-light-surface-container-low dark:bg-dark-surface-container-low font-label text-label-sm">
                    <tr>
                      <th className="px-2 py-1">Split</th>
                      <th className="px-2 py-1 text-right">Total</th>
                      <th className="px-2 py-1 text-right">Hits</th>
                      <th className="px-2 py-1 text-right">Stops</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                    {data.evaluationAnalytics.byDatasetSplit.map((sp) => (
                      <tr key={sp.split}>
                        <td className="px-2 py-1">{sp.split}</td>
                        <td className="px-2 py-1 text-right">{sp.count}</td>
                        <td className="px-2 py-1 text-right">{sp.hits}</td>
                        <td className="px-2 py-1 text-right">{sp.stops}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Record post-outcome evaluations in Analysis History to populate split metrics.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
              <div>
                <h4 className="font-label text-label-sm mb-1">Rule Adherence</h4>
                {data?.evaluationAnalytics && data.evaluationAnalytics.byRuleAdherence.length > 0 ? (
                  <div className="space-y-1 font-mono text-[12px]">
                    {data.evaluationAnalytics.byRuleAdherence.map((row) => (
                      <div key={row.label} className="flex justify-between gap-2">
                        <span className="truncate font-body">{row.label}</span>
                        <span>{row.count}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">—</p>
                )}
              </div>
              <div>
                <h4 className="font-label text-label-sm mb-1">Target Sequence</h4>
                {data?.evaluationAnalytics && data.evaluationAnalytics.byTargetSequence.length > 0 ? (
                  <div className="space-y-1 font-mono text-[12px]">
                    {data.evaluationAnalytics.byTargetSequence.map((row) => (
                      <div key={row.label} className="flex justify-between gap-2">
                        <span className="truncate font-body">{row.label}</span>
                        <span>{row.count}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">—</p>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* AI Prediction Evaluation Summary */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface">
          <h3 className="font-title text-title-lg mb-gutter-sm">AI Analysis Decisions</h3>
          {data && data.analysisDecisions.length > 0 ? (
            <div className="space-y-1.5 font-mono text-mono-sm">
              {data.analysisDecisions.map((d) => (
                <div key={d.decision} className="flex justify-between">
                  <span>{d.decision}</span>
                  <span className="tabular-nums">{d.count}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No saved AI analysis decisions yet.
            </p>
          )}
        </div>
        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface">
          <h3 className="font-title text-title-lg mb-gutter-sm">Post-Outcome Evaluations</h3>
          {data && data.evaluationOutcomes.length > 0 ? (
            <div className="space-y-1.5 font-mono text-mono-sm">
              {data.evaluationOutcomes.map((ev) => (
                <div key={ev.outcome} className="flex justify-between">
                  <span>{ev.outcome}</span>
                  <span className="tabular-nums">{ev.count}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No post-outcome evaluations recorded yet.
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
