import { useEffect, useState, useCallback } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { ArrowRight, RefreshCw, AlertCircle } from 'lucide-react';
import { apiFetch, formatCurrency, formatR, formatUtcDateTime } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';
import type { DashboardResponse, RouteId } from '../types';

interface DashboardPageProps {
  isDark: boolean;
  onNavigate: (route: RouteId) => void;
  onOpenAnalysis: (id: string) => void;
  onOpenTrade: (id: string) => void;
}

const PERIODS = ['30D', '90D', 'YTD', 'ALL'] as const;

export function DashboardPage({
  isDark,
  onNavigate,
  onOpenAnalysis,
  onOpenTrade,
}: DashboardPageProps) {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>('ALL');
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (selectedPeriod: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<DashboardResponse>(`/api/dashboard?period=${selectedPeriod}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(period);
  }, [load, period]);

  const metrics = data?.metrics;
  const chartStroke = isDark ? '#4ade80' : '#15803d';
  const gridColor = isDark ? '#2e2e34' : '#d4d2d6';
  const axisColor = isDark ? '#a1a1aa' : '#525156';
  const totalDecided =
    (metrics?.winningTrades ?? 0) + (metrics?.losingTrades ?? 0) + (metrics?.breakevenTrades ?? 0);

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      {data && !data.geminiConfigured && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-warning dark:border-dark-warning bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container flex flex-wrap items-center justify-between gap-gutter-sm font-body text-body-sm">
          <div className="flex items-center gap-gutter-sm">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              <strong>GEMINI_API_KEY</strong> is not configured. Add it to your server environment (Secrets panel or <code>.env</code>) and restart to enable live analysis, embeddings, and the Learning Assistant.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="font-label text-label-sm underline whitespace-nowrap"
          >
            View Setup Status
          </button>
        </div>
      )}

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container flex items-center justify-between font-body text-body-sm">
          <span>{error}</span>
          <button type="button" onClick={() => load(period)} className="font-label text-label-sm underline">
            Retry
          </button>
        </div>
      )}

      {/* Top Controls */}
      <div className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Executive Overview
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Live metrics calculated from your PostgreSQL journal and immutable AI analysis records.
          </p>
        </div>
        <div className="flex items-center gap-gutter-sm">
          <div className="inline-flex rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface p-0.5">
            {PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={`px-gutter-sm py-1 rounded-sm font-label text-label-sm transition-colors ${
                  period === p
                    ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => load(period)}
            disabled={loading}
            aria-label="Refresh dashboard"
            className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 4 Core KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-xs">
          <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Net P&amp;L ({period})
          </span>
          <span
            className={`font-mono text-mono-lg tabular-nums ${
              (metrics?.netPnlUsd ?? 0) > 0
                ? 'text-light-bullish dark:text-dark-bullish'
                : (metrics?.netPnlUsd ?? 0) < 0
                  ? 'text-light-bearish dark:text-dark-bearish'
                  : 'text-light-on-surface dark:text-dark-on-surface'
            }`}
          >
            {metrics ? formatCurrency(metrics.netPnlUsd) : '—'}
          </span>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant font-mono tabular-nums">
            {metrics ? `${formatR(metrics.netR)} across ${metrics.takenTrades} taken` : 'Loading...'}
          </span>
        </div>

        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-xs">
          <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Win Rate
          </span>
          <span className="font-mono text-mono-lg tabular-nums text-light-on-surface dark:text-dark-on-surface">
            {metrics && metrics.winRatePct !== null ? `${metrics.winRatePct.toFixed(1)}%` : '—'}
          </span>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {metrics ? `${metrics.winningTrades}W / ${metrics.losingTrades}L / ${metrics.breakevenTrades}BE` : 'Loading...'}
          </span>
        </div>

        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-xs">
          <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Profit Factor
          </span>
          <span className="font-mono text-mono-lg tabular-nums text-light-on-surface dark:text-dark-on-surface">
            {metrics && metrics.profitFactor !== null ? metrics.profitFactor.toFixed(2) : '—'}
          </span>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Expectancy: {metrics && metrics.expectancyR !== null ? formatR(metrics.expectancyR) : '—'}
          </span>
        </div>

        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-xs">
          <span className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Saved Analyses
          </span>
          <span className="font-mono text-mono-lg tabular-nums text-light-on-surface dark:text-dark-on-surface">
            {data ? data.counts.total_analyses : '—'}
          </span>
          <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {data ? `${data.counts.approved_chunks} approved ICT chunks` : 'Loading...'}
          </span>
        </div>
      </section>

      {/* Equity Curve + Win/Loss Distribution */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg">
        <div className="lg:col-span-2 p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
          <div className="flex items-center justify-between gap-gutter-md">
            <div>
              <h3 className="font-title text-title-lg text-light-on-surface dark:text-dark-on-surface">
                Equity Curve (Cumulative R)
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Max Drawdown: {metrics ? `${formatR(metrics.maxDrawdownR)} (${formatCurrency(metrics.maxDrawdownUsd)})` : '—'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('performance')}
              className="inline-flex items-center gap-1 font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
            >
              Analytics <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {metrics && metrics.equityCurve.length > 0 ? (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={metrics.equityCurve}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                  <XAxis dataKey="date" tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} />
                  <YAxis tick={{ fill: axisColor, fontSize: 11 }} stroke={gridColor} tickFormatter={(v) => `${v}R`} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#18181b' : '#ffffff',
                      borderColor: gridColor,
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                    formatter={(value: unknown, name: unknown) => [
                      name === 'cumR' ? `${Number(value).toFixed(2)}R` : formatCurrency(Number(value)),
                      name === 'cumR' ? 'Cumulative R' : 'Cumulative USD',
                    ]}
                  />
                  <Area
                    type="monotone"
                    dataKey="cumR"
                    stroke={chartStroke}
                    strokeWidth={2}
                    fill={chartStroke}
                    fillOpacity={0.14}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[260px] flex flex-col items-center justify-center text-center border border-dashed border-light-outline-variant dark:border-dark-outline-variant rounded bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-lg gap-gutter-sm">
              <p className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                No executed trades logged yet
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-md">
                Record your executed trades in the Trading Journal to plot your live cumulative R-multiple equity curve and drawdown.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('trading-journal')}
                className="mt-1 px-gutter-md py-gutter-xs rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md"
              >
                Open Trading Journal
              </button>
            </div>
          )}
        </div>

        {/* Win / Loss Distribution + Research Counts */}
        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col justify-between gap-gutter-lg">
          <div className="flex flex-col gap-gutter-md">
            <h3 className="font-title text-title-lg text-light-on-surface dark:text-dark-on-surface">
              Outcome Distribution
            </h3>
            {totalDecided > 0 && metrics ? (
              <div className="flex flex-col gap-gutter-md">
                <div className="h-3 w-full rounded-sm overflow-hidden flex bg-light-surface-container dark:bg-dark-surface-container">
                  <div
                    className="bg-light-bullish dark:bg-dark-bullish h-full"
                    style={{ width: `${(metrics.winningTrades / totalDecided) * 100}%` }}
                  />
                  <div
                    className="bg-light-outline dark:bg-dark-outline h-full"
                    style={{ width: `${(metrics.breakevenTrades / totalDecided) * 100}%` }}
                  />
                  <div
                    className="bg-light-bearish dark:bg-dark-bearish h-full"
                    style={{ width: `${(metrics.losingTrades / totalDecided) * 100}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-gutter-sm font-mono text-mono-sm tabular-nums">
                  <div>
                    <div className="text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm">Wins</div>
                    <div className="text-light-bullish dark:text-dark-bullish">{metrics.winningTrades}</div>
                  </div>
                  <div>
                    <div className="text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm">BE</div>
                    <div>{metrics.breakevenTrades}</div>
                  </div>
                  <div>
                    <div className="text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm">Losses</div>
                    <div className="text-light-bearish dark:text-dark-bearish">{metrics.losingTrades}</div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No closed outcomes recorded in this period.
              </p>
            )}
          </div>

          <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md flex flex-col gap-gutter-sm">
            <div className="flex justify-between font-body text-body-sm">
              <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Approved Sources</span>
              <span className="font-mono tabular-nums">{data?.counts.approved_sources ?? '—'}</span>
            </div>
            <div className="flex justify-between font-body text-body-sm">
              <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Evaluations Logged</span>
              <span className="font-mono tabular-nums">{data?.counts.total_evaluations ?? '—'}</span>
            </div>
            <div className="flex justify-between font-body text-body-sm">
              <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Avg Win / Avg Loss</span>
              <span className="font-mono tabular-nums">
                {metrics ? `${formatR(metrics.avgWinR)} / ${formatR(metrics.avgLossR)}` : '—'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Recent Analyses & Recent Trades */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg">
        <div className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-hidden flex flex-col">
          <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between">
            <h3 className="font-title text-title-lg text-light-on-surface dark:text-dark-on-surface">
              Recent Analyses
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('analysis-history')}
              className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
            >
              View All
            </button>
          </div>
          {data && data.recentAnalyses.length > 0 ? (
            <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
              {data.recentAnalyses.map((a) => (
                <button
                  key={a.analysis_id}
                  type="button"
                  onClick={() => onOpenAnalysis(a.analysis_id)}
                  className="w-full px-gutter-lg py-gutter-md flex items-center justify-between gap-gutter-md text-left hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-gutter-sm">
                      <span className="font-mono text-mono-md text-light-on-surface dark:text-dark-on-surface">
                        {a.instrument_id}
                      </span>
                      <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                        {a.session_label || 'Session'}
                      </span>
                    </div>
                    <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {formatUtcDateTime(a.analysis_time_utc)}
                    </div>
                  </div>
                  <div className="flex items-center gap-gutter-sm shrink-0">
                    {a.bias && (
                      <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        {a.bias}
                      </span>
                    )}
                    <StatusBadge status={a.decision || a.status} />
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="p-gutter-lg text-center flex flex-col items-center gap-gutter-sm">
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No AI market analyses have been saved yet.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('market-analysis')}
                className="px-gutter-md py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-md"
              >
                Run Market Analysis
              </button>
            </div>
          )}
        </div>

        <div className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-hidden flex flex-col">
          <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between">
            <h3 className="font-title text-title-lg text-light-on-surface dark:text-dark-on-surface">
              Recent Journal Executions
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('trading-journal')}
              className="font-label text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
            >
              View Journal
            </button>
          </div>
          {data && data.recentTrades.length > 0 ? (
            <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
              {data.recentTrades.map((t) => (
                <button
                  key={t.trade_id}
                  type="button"
                  onClick={() => onOpenTrade(t.trade_id)}
                  className="w-full px-gutter-lg py-gutter-md flex items-center justify-between gap-gutter-md text-left hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-gutter-sm">
                      <span className="font-mono text-mono-md text-light-on-surface dark:text-dark-on-surface">
                        {t.instrument_id || '—'}
                      </span>
                      <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        {t.direction || '—'} · {t.execution_status}
                      </span>
                    </div>
                    <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                      {t.setup_type || formatUtcDateTime(t.trade_date)}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div
                      className={`text-mono-md ${
                        (t.result_r ?? 0) > 0
                          ? 'text-light-bullish dark:text-dark-bullish'
                          : (t.result_r ?? 0) < 0
                            ? 'text-light-bearish dark:text-dark-bearish'
                            : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                      }`}
                    >
                      {formatR(t.result_r)}
                    </div>
                    <div className="text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {formatCurrency(t.result_usd)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="p-gutter-lg text-center flex flex-col items-center gap-gutter-sm">
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No trade executions recorded yet.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('trading-journal')}
                className="px-gutter-md py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-md"
              >
                Log First Trade
              </button>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
