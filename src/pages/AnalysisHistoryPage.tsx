import { useEffect, useState, useCallback } from 'react';
import { Search, Plus, Lock, CheckCircle2, Download, X, Image as ImageIcon } from 'lucide-react';
import { apiFetch, formatUtcDateTime } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';
import { StructuredAnalysisView } from '../components/StructuredAnalysisView';
import type {
  AnalysisDetailResponse,
  AnalysisListItem,
  Instrument,
  PrefillJournalPlan,
} from '../types';

interface AnalysisHistoryPageProps {
  instruments: Instrument[];
  selectedAnalysisId: string | null;
  onSelectAnalysis: (id: string | null) => void;
  onLogExecution: (plan: PrefillJournalPlan) => void;
  onStartNewAnalysis: () => void;
}

export function AnalysisHistoryPage({
  instruments,
  selectedAnalysisId,
  onSelectAnalysis,
  onLogExecution,
  onStartNewAnalysis,
}: AnalysisHistoryPageProps) {
  const [list, setList] = useState<AnalysisListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [instrumentFilter, setInstrumentFilter] = useState('ALL');
  const [decisionFilter, setDecisionFilter] = useState('ALL');
  const [biasFilter, setBiasFilter] = useState('ALL');

  const [detail, setDetail] = useState<AnalysisDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Separate evaluation form state
  const [evalSplit, setEvalSplit] = useState<'forward' | 'val' | 'dev'>('forward');
  const [evalOutcome, setEvalOutcome] = useState('TP1_HIT');
  const [evalRuleAdherence, setEvalRuleAdherence] = useState('Followed ICT rules');
  const [evalNoTradeQuality, setEvalNoTradeQuality] = useState('');
  const [evalNotes, setEvalNotes] = useState('');
  const [evalSaving, setEvalSaving] = useState(false);
  const [evalSavedMsg, setEvalSavedMsg] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<{ url: string; label: string } | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (instrumentFilter !== 'ALL') params.set('instrument', instrumentFilter);
      if (decisionFilter !== 'ALL') params.set('decision', decisionFilter);
      if (biasFilter !== 'ALL') params.set('bias', biasFilter);
      const res = await apiFetch<AnalysisListItem[]>(`/api/analyses?${params.toString()}`);
      setList(res);
      if (res.length > 0 && (!selectedAnalysisId || !res.some((r) => r.analysis_id === selectedAnalysisId))) {
        onSelectAnalysis(res[0].analysis_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load analysis history.');
    } finally {
      setLoading(false);
    }
  }, [query, instrumentFilter, decisionFilter, biasFilter, selectedAnalysisId, onSelectAnalysis]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedAnalysisId) {
      setDetail(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    setEvalSavedMsg(null);
    apiFetch<AnalysisDetailResponse>(`/api/analyses/${selectedAnalysisId}`)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch(() => {
        if (active) setDetail(null);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedAnalysisId]);

  const handleSaveEvaluation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setEvalSaving(true);
    setEvalSavedMsg(null);
    try {
      await apiFetch(`/api/analyses/${detail.session.analysis_id}/evaluations`, {
        method: 'POST',
        body: JSON.stringify({
          dataset_split: evalSplit,
          outcome: evalOutcome,
          rule_adherence: evalRuleAdherence || null,
          no_trade_quality: evalNoTradeQuality || null,
          review_notes: evalNotes,
        }),
      });
      const updated = await apiFetch<AnalysisDetailResponse>(
        `/api/analyses/${detail.session.analysis_id}`
      );
      setDetail(updated);
      setEvalNotes('');
      setEvalSavedMsg('Evaluation record saved separately without modifying the original prediction.');
      loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save evaluation.');
    } finally {
      setEvalSaving(false);
    }
  };

  const latestOutput = detail?.outputs[0] ?? null;
  const latestPlan = detail?.plans[0] ?? null;
  const scenarios = latestOutput?.scenarios_json ?? {};

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      {/* Header & Filters */}
      <div className="flex flex-wrap items-end justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Immutable Analysis History
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Saved AI predictions are locked after creation. Post-trade evaluations are stored in a separate table.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-xs">
          <a
            href="/api/evaluations/export?format=csv"
            download="ict-evaluations.csv"
            className="inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
          >
            <Download className="w-3.5 h-3.5" /> Export Eval CSV
          </a>
          <a
            href="/api/evaluations/export?format=json"
            download="ict-evaluations.json"
            className="inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
          >
            <Download className="w-3.5 h-3.5" /> JSON
          </a>
          <button
            type="button"
            onClick={onStartNewAnalysis}
            className="inline-flex items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md"
          >
            <Plus className="w-4 h-4" /> New Analysis
          </button>
        </div>
      </div>

      <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-wrap items-center gap-gutter-sm">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search instrument, session, setup, or notes..."
            className="w-full pl-9 pr-3 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm focus:outline-none focus:ring-2 focus:ring-light-outline dark:focus:ring-dark-outline"
          />
        </div>

        <select
          value={instrumentFilter}
          onChange={(e) => setInstrumentFilter(e.target.value)}
          className="px-3 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
        >
          <option value="ALL">All Instruments</option>
          {instruments.map((i) => (
            <option key={i.instrument_id} value={i.instrument_id}>
              {i.instrument_id}
            </option>
          ))}
        </select>

        <select
          value={decisionFilter}
          onChange={(e) => setDecisionFilter(e.target.value)}
          className="px-3 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
        >
          <option value="ALL">All Statuses</option>
          <option value="VALID_SETUP">VALID SETUP</option>
          <option value="NO_TRADE">NO TRADE</option>
          <option value="INSUFFICIENT_DATA">INSUFFICIENT DATA</option>
        </select>

        <select
          value={biasFilter}
          onChange={(e) => setBiasFilter(e.target.value)}
          className="px-3 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
        >
          <option value="ALL">All Bias</option>
          <option value="BULLISH">BULLISH</option>
          <option value="BEARISH">BEARISH</option>
          <option value="NEUTRAL">NEUTRAL</option>
          <option value="UNCLEAR">UNCLEAR</option>
        </select>
      </div>

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
          {error}
        </div>
      )}

      {/* Main Split View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        {/* Left List */}
        <div className="lg:col-span-5 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-hidden">
          {loading ? (
            <div className="p-gutter-lg text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Loading saved analyses...
            </div>
          ) : list.length === 0 ? (
            <div className="p-gutter-xl text-center flex flex-col items-center gap-gutter-sm">
              <p className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                No analysis records found
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Run a top-down market analysis to create an immutable prediction snapshot in PostgreSQL.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant max-h-[760px] overflow-y-auto">
              {list.map((item) => {
                const isSelected = item.analysis_id === selectedAnalysisId;
                return (
                  <button
                    key={item.analysis_id}
                    type="button"
                    onClick={() => onSelectAnalysis(item.analysis_id)}
                    className={`w-full p-gutter-md text-left flex flex-col gap-gutter-xs transition-colors ${
                      isSelected
                        ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high'
                        : 'hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-gutter-sm">
                      <div className="flex items-center gap-gutter-sm">
                        <span className="font-mono text-mono-md text-light-on-surface dark:text-dark-on-surface">
                          {item.instrument_id}
                        </span>
                        <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                          {item.bias || '—'}
                        </span>
                      </div>
                      <StatusBadge status={item.decision || item.status} />
                    </div>
                    <div className="flex items-center justify-between gap-gutter-sm font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      <span className="truncate">{item.session_label || 'Session'}</span>
                      <span className="font-mono text-mono-sm shrink-0">
                        {formatUtcDateTime(item.analysis_time_utc)}
                      </span>
                    </div>
                    <div className="flex items-center gap-gutter-md font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      <span>Model: {item.model_version || '—'}</span>
                      <span>Evals: {item.evaluation_count}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail Snapshot */}
        <div className="lg:col-span-7 flex flex-col gap-gutter-lg">
          {detailLoading ? (
            <div className="p-gutter-xl rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Loading snapshot...
            </div>
          ) : !detail ? (
            <div className="p-gutter-xl rounded-md border border-dashed border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Select an analysis record to inspect its immutable snapshot and evaluations.
            </div>
          ) : (
            <>
              <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
                <div className="flex flex-wrap items-start justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
                  <div>
                    <div className="flex items-center gap-gutter-sm">
                      <h3 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface font-mono">
                        {detail.session.instrument_id} — {detail.session.session_label || 'Session'}
                      </h3>
                      <span className="inline-flex items-center gap-1 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        <Lock className="w-3.5 h-3.5" /> Immutable
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {formatUtcDateTime(detail.session.analysis_time_utc)} ({detail.session.timezone}) · Model: {latestOutput?.model_version || detail.session.model_version || '—'} · Prompt: {detail.session.prompt_version || '—'}
                    </p>
                  </div>
                  <div className="flex items-center gap-gutter-sm">
                    <StatusBadge status={latestOutput?.decision || detail.session.status} />
                    {latestPlan && (
                      <button
                        type="button"
                        onClick={() =>
                          onLogExecution({
                            plan_id: latestPlan.plan_id,
                            analysis_id: detail.session.analysis_id,
                            instrument_id: detail.session.instrument_id,
                            direction: latestPlan.side,
                            setup_type: latestOutput?.setup_status || '',
                            session_label: detail.session.session_label || '',
                            planned_entry: latestPlan.entry_min,
                            planned_stop_loss: latestPlan.stop_loss,
                          })
                        }
                        className="px-gutter-sm py-1 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm"
                      >
                        Log Execution
                      </button>
                    )}
                  </div>
                </div>

                <StructuredAnalysisView
                  instrument={detail.session.instrument_id}
                  decision={latestOutput?.decision || detail.session.status}
                  directionalBias={latestOutput?.bias || 'UNCLEAR'}
                  setupType={scenarios.setup_type ?? latestOutput?.setup_status ?? null}
                  side={latestPlan?.side ?? null}
                  entryMin={latestPlan?.entry_min ?? null}
                  entryMax={latestPlan?.entry_max ?? null}
                  stopLoss={latestPlan?.stop_loss ?? null}
                  target1={latestPlan?.target_1 ?? null}
                  target2={latestPlan?.target_2 ?? null}
                  target3={latestPlan?.target_3 ?? null}
                  rrComputation={latestPlan?.risk_reward_json ?? null}
                  higherTimeframeContext={scenarios.higher_timeframe_context ?? null}
                  marketStructure={scenarios.market_structure ?? null}
                  intermediateTimeframeAnalysis={scenarios.intermediate_timeframe_analysis ?? null}
                  lowerTimeframeConfirmation={scenarios.lower_timeframe_confirmation ?? null}
                  liquidityObservations={scenarios.liquidity_observations ?? []}
                  pdArrays={scenarios.pd_arrays ?? []}
                  evidenceFor={latestOutput?.evidence_for ?? []}
                  evidenceAgainst={latestOutput?.evidence_against ?? []}
                  missingInformation={latestOutput?.missing_data ?? []}
                  invalidationConditions={scenarios.invalidation_conditions ?? []}
                  bullishScenario={scenarios.bullish_scenario ?? null}
                  bearishScenario={scenarios.bearish_scenario ?? null}
                  reasoning={scenarios.reasoning ?? null}
                  exitGuidance={scenarios.exit_guidance ?? null}
                  retrievalMode={scenarios.retrieval_mode ?? null}
                  retrievedSources={scenarios.retrieved_sources ?? []}
                />

                {detail.charts.some((c) => c.has_image) && (
                  <div className="space-y-1.5 pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant">
                    <div className="inline-flex items-center gap-1.5 font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
                      <ImageIcon className="w-3.5 h-3.5" /> Saved Chart Snapshots
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-gutter-xs">
                      {detail.charts
                        .filter((c) => c.has_image)
                        .map((c) => {
                          const imgUrl = `/api/analyses/${detail.session.analysis_id}/charts/${c.chart_id}/image`;
                          return (
                            <button
                              key={c.chart_id}
                              type="button"
                              onClick={() =>
                                setLightboxUrl({
                                  url: imgUrl,
                                  label: `${detail.session.instrument_id} ${c.timeframe} — ${c.file_reference}`,
                                })
                              }
                              className="group relative rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden bg-light-surface-container-low dark:bg-dark-surface-container-low text-left"
                            >
                              <img
                                src={imgUrl}
                                alt={`${c.timeframe} chart`}
                                className="w-full h-24 object-cover group-hover:opacity-90 transition-opacity"
                                loading="lazy"
                              />
                              <span className="block px-1.5 py-0.5 font-mono text-[10px] truncate">
                                {c.timeframe} · {c.file_reference}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-gutter-md pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  <span>Charts: {detail.charts.map((c) => c.timeframe).join(', ') || 'None'}</span>
                  <span>OHLC Inputs: {detail.marketDataInputs.length}</span>
                  <span>Tokens: {(latestOutput?.tokens_in ?? 0) + (latestOutput?.tokens_out ?? 0)}</span>
                  <span>Est. Cost: ${Number(latestOutput?.cost_usd ?? 0).toFixed(5)}</span>
                </div>
              </div>

              {/* Separate Evaluation Section */}
              <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
                <h3 className="font-title text-title-lg text-light-on-surface dark:text-dark-on-surface">
                  Post-Outcome Evaluation (Separate Record)
                </h3>

                {evalSavedMsg && (
                  <div className="px-gutter-sm py-gutter-xs rounded bg-light-bullish-container dark:bg-dark-bullish-container text-light-on-bullish-container dark:text-dark-on-bullish-container font-body text-body-sm flex items-center gap-gutter-sm">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{evalSavedMsg}</span>
                  </div>
                )}

                <form onSubmit={handleSaveEvaluation} className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
                  <div>
                    <label className="block font-label text-label-sm mb-1">Outcome</label>
                    <select
                      value={evalOutcome}
                      onChange={(e) => setEvalOutcome(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                    >
                      <option value="TP1_HIT">TP1 Hit</option>
                      <option value="TP2_HIT">TP2 Hit</option>
                      <option value="TP3_HIT">TP3 Hit</option>
                      <option value="STOP_HIT">Stop Hit</option>
                      <option value="INVALIDATED_BEFORE_ENTRY">Invalidated Before Entry</option>
                      <option value="CORRECT_NO_TRADE">Correct No Trade</option>
                      <option value="MISSED_VALID_MOVE">Missed Valid Move</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-label text-label-sm mb-1">Dataset Split</label>
                    <select
                      value={evalSplit}
                      onChange={(e) => setEvalSplit(e.target.value as 'forward' | 'val' | 'dev')}
                      className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                    >
                      <option value="forward">forward</option>
                      <option value="val">val</option>
                      <option value="dev">dev</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-label text-label-sm mb-1">Rule Adherence</label>
                    <input
                      type="text"
                      value={evalRuleAdherence}
                      onChange={(e) => setEvalRuleAdherence(e.target.value)}
                      placeholder="Followed ICT rules"
                      className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-label text-label-sm mb-1">Review Notes</label>
                    <input
                      type="text"
                      value={evalNotes}
                      onChange={(e) => setEvalNotes(e.target.value)}
                      placeholder="Post-session observation..."
                      className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-label text-label-sm mb-1">No-Trade Quality</label>
                    <input
                      type="text"
                      value={evalNoTradeQuality}
                      onChange={(e) => setEvalNoTradeQuality(e.target.value)}
                      placeholder="Optional"
                      className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                    />
                  </div>
                  <div className="sm:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={evalSaving}
                      className="px-gutter-md py-gutter-xs rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md disabled:opacity-50"
                    >
                      {evalSaving ? 'Saving...' : 'Save Evaluation'}
                    </button>
                  </div>
                </form>

                {detail.evaluations.length > 0 && (
                  <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-md space-y-gutter-sm">
                    {detail.evaluations.map((ev) => (
                      <div
                        key={ev.evaluation_id}
                        className="p-gutter-sm rounded bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-wrap justify-between gap-gutter-sm font-body text-body-sm"
                      >
                        <div>
                          <span className="font-mono text-mono-sm font-semibold">{ev.outcome}</span>
                          <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">
                            {' '}· {ev.dataset_split} {ev.rule_adherence ? `· ${ev.rule_adherence}` : ''}
                          </span>
                          {ev.review_notes && (
                            <p className="text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5">
                              {ev.review_notes}
                            </p>
                          )}
                        </div>
                        <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                          {formatUtcDateTime(ev.evaluated_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {lightboxUrl && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl w-full max-h-[90vh] flex flex-col bg-light-surface dark:bg-dark-surface rounded-md overflow-hidden border border-light-outline-variant dark:border-dark-outline-variant"
          >
            <div className="px-4 py-2 flex items-center justify-between border-b border-light-outline-variant dark:border-dark-outline-variant">
              <span className="font-mono text-mono-sm truncate">{lightboxUrl.label}</span>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                aria-label="Close chart preview"
                className="p-1 rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 overflow-auto flex items-center justify-center bg-black/40">
              <img
                src={lightboxUrl.url}
                alt={lightboxUrl.label}
                className="max-w-full max-h-[78vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
