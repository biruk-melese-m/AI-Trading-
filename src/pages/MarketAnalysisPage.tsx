import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Upload,
  X,
  AlertCircle,
  Loader2,
  Calendar,
  Plus,
  Trash2,
  FileSpreadsheet,
  Bookmark,
  CheckSquare,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, formatUtcDateTime } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';
import { StructuredAnalysisView } from '../components/StructuredAnalysisView';
import type {
  AnalysisTemplate,
  EconomicEvent,
  ForexFactorySyncState,
  Instrument,
  OhlcParseSummary,
  PrefillJournalPlan,
  RiskRewardComputation,
  TimeframeCode,
} from '../types';

const ICT_CHECKLIST_ITEMS = [
  'HTF bias aligned (1D / 4H)',
  'Liquidity sweep confirmed (BSL / SSL)',
  'Displacement + MSS present',
  'PD array zone clear (FVG / OB / Breaker)',
  'Killzone / macro timing valid',
  'Objective stop / invalidation defined',
  'High-impact economic events checked',
] as const;

const REQUIRED_TIMEFRAMES: TimeframeCode[] = ['1D', '4H', '1H', '15m', '5m', '3m', '1m'];

interface UploadedChart {
  timeframe: TimeframeCode;
  fileName: string;
  dataUrl: string;
}

interface ParsedAnalysisResponse {
  analysisId: string;
  status: string;
  plan: { plan_id: string } | null;
  rrComputation: RiskRewardComputation | null;
  retrievalMode: string;
  retrievedSources: Array<{
    chunk_id: string;
    source_title: string;
    lesson_title: string;
    creator: string;
    lesson_url: string | null;
    knowledge_label: string;
  }>;
  parsedOutput: {
    analysis_status: 'VALID_SETUP' | 'NO_TRADE' | 'INSUFFICIENT_DATA';
    instrument: string;
    directional_bias: string;
    higher_timeframe_context: string;
    market_structure: string;
    liquidity_observations: string[];
    pd_arrays: string[];
    intermediate_timeframe_analysis: string;
    lower_timeframe_confirmation: string;
    setup_type: string | null;
    side: 'LONG' | 'SHORT' | null;
    entry: { min: number | null; max: number | null; rationale: string } | null;
    stop_loss: number | null;
    take_profit_levels: Array<{ label: string; price: number | null; rationale: string }>;
    invalidation_conditions: string[];
    reasoning: string;
    evidence_for: string[];
    evidence_against: string[];
    missing_information: string[];
    knowledge_sources: string[];
    bullish_scenario: { condition: string; target: string; invalidation: string };
    bearish_scenario: { condition: string; target: string; invalidation: string };
    exit_guidance: string;
  };
}

interface MarketAnalysisPageProps {
  instruments: Instrument[];
  defaultInstrument: string;
  defaultTimezone: string;
  geminiConfigured: boolean;
  onOpenAnalysis: (id: string) => void;
  onLogExecution: (plan: PrefillJournalPlan) => void;
  onNavigateSettings: () => void;
}

export function MarketAnalysisPage({
  instruments,
  defaultInstrument,
  defaultTimezone,
  geminiConfigured,
  onOpenAnalysis,
  onLogExecution,
  onNavigateSettings,
}: MarketAnalysisPageProps) {
  const [instrumentId, setInstrumentId] = useState(defaultInstrument || 'NQ');
  const [contract, setContract] = useState('');
  const [priceFeed, setPriceFeed] = useState('CME / TradingView');
  const [sessionLabel, setSessionLabel] = useState('NY AM Killzone');
  const [timezone, setTimezone] = useState(defaultTimezone || 'America/New_York');
  const [analysisTime, setAnalysisTime] = useState(() => new Date().toISOString().slice(0, 16));
  const [notes, setNotes] = useState('');

  // Multi-timeframe chart uploads (ZERO pre-attached mock images)
  const [charts, setCharts] = useState<Partial<Record<TimeframeCode, UploadedChart>>>({});
  const fileInputRefs = useRef<Partial<Record<TimeframeCode, HTMLInputElement | null>>>({});

  // CSV OHLC state
  const [ohlcCsv, setOhlcCsv] = useState('');
  const [ohlcTimeframe, setOhlcTimeframe] = useState<TimeframeCode>('5m');
  const [ohlcSummary, setOhlcSummary] = useState<OhlcParseSummary | null>(null);
  const [ohlcError, setOhlcError] = useState<string | null>(null);
  const [ohlcParsing, setOhlcParsing] = useState(false);

  // Economic calendar state (Forex Factory auto-sync + manual DB entries)
  const [includeEcon, setIncludeEcon] = useState(true);
  const [econEvents, setEconEvents] = useState<EconomicEvent[]>([]);
  const [econMessage, setEconMessage] = useState('');
  const [ffSyncState, setFfSyncState] = useState<ForexFactorySyncState | null>(null);
  const [syncingFf, setSyncingFf] = useState(false);
  const [econImpactFilter, setEconImpactFilter] = useState<'ALL' | 'HIGH' | 'MEDIUM' | 'LOW'>('ALL');
  const [econNotice, setEconNotice] = useState<string | null>(null);
  const [showEconForm, setShowEconForm] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evCurrency, setEvCurrency] = useState('USD');
  const [evImpact, setEvImpact] = useState<'HIGH' | 'MEDIUM' | 'LOW'>('HIGH');
  const [evTime, setEvTime] = useState(() => new Date().toISOString().slice(0, 16));
  const [evForecast, setEvForecast] = useState('');
  const [evPrevious, setEvPrevious] = useState('');
  const [evActual, setEvActual] = useState('');

  // Submission & Output state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<ParsedAnalysisResponse | null>(null);

  // Saved analysis templates & pre-trade checklist (#10)
  const [templates, setTemplates] = useState<AnalysisTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);
  const [checkedItems, setCheckedItems] = useState<string[]>([]);

  useEffect(() => {
    if (defaultInstrument && instruments.some((i) => i.instrument_id === defaultInstrument)) {
      setInstrumentId(defaultInstrument);
    } else if (instruments.length > 0 && !instruments.some((i) => i.instrument_id === instrumentId)) {
      setInstrumentId(instruments[0].instrument_id);
    }
  }, [defaultInstrument, instruments, instrumentId]);

  const loadEconEvents = useCallback(async () => {
    try {
      const res = await apiFetch<{
        forexFactoryConfigured?: boolean;
        forexFactorySync?: ForexFactorySyncState | null;
        myfxbookConfigured?: boolean;
        statusMessage: string;
        events: EconomicEvent[];
      }>('/api/economic-events');
      setEconEvents(res.events);
      setEconMessage(res.statusMessage);
      if (res.forexFactorySync) {
        setFfSyncState(res.forexFactorySync);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const handleSyncForexFactory = async () => {
    setSyncingFf(true);
    setEconNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        fetched: number;
        inserted: number;
        updated: number;
        cached?: boolean;
        error?: string;
        syncState?: ForexFactorySyncState;
      }>('/api/economic-events/sync-forexfactory', { method: 'POST' });
      if (res.syncState) {
        setFfSyncState(res.syncState);
      }
      if (res.ok) {
        setEconNotice(
          res.cached
            ? `Already up to date (${res.fetched} Forex Factory events synced within the last 5 minutes).`
            : `Synced ${res.fetched} Forex Factory event(s): ${res.inserted} new, ${res.updated} updated.`
        );
      } else {
        setEconNotice(res.error || 'Forex Factory sync returned an error.');
      }
      await loadEconEvents();
    } catch (err) {
      setEconNotice(err instanceof Error ? err.message : 'Unable to sync Forex Factory news.');
    } finally {
      setSyncingFf(false);
    }
  };

  const loadTemplates = useCallback(async () => {
    try {
      const list = await apiFetch<AnalysisTemplate[]>('/api/analysis-templates');
      setTemplates(list);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    loadEconEvents();
    loadTemplates();
  }, [loadEconEvents, loadTemplates]);

  const applyTemplate = (id: string) => {
    setSelectedTemplateId(id);
    const tpl = templates.find((t) => t.template_id === id);
    if (!tpl) return;
    setInstrumentId(tpl.instrument_id);
    setContract(tpl.contract || '');
    setPriceFeed(tpl.price_feed || 'CME / TradingView');
    setSessionLabel(tpl.session_label || 'NY AM Killzone');
    setTimezone(tpl.timezone || 'America/New_York');
    if (tpl.default_notes) {
      setNotes(tpl.default_notes);
    }
    setTemplateNotice(`Loaded template "${tpl.name}".`);
  };

  const handleSaveTemplate = async () => {
    if (!templateName.trim()) return;
    try {
      const created = await apiFetch<AnalysisTemplate>('/api/analysis-templates', {
        method: 'POST',
        body: JSON.stringify({
          name: templateName.trim(),
          instrument_id: instrumentId,
          contract: contract || null,
          price_feed: priceFeed || null,
          session_label: sessionLabel || null,
          timezone,
          default_notes: notes || null,
        }),
      });
      setTemplateName('');
      setShowSaveTemplate(false);
      setSelectedTemplateId(created.template_id);
      setTemplateNotice(`Saved template "${created.name}".`);
      await loadTemplates();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not save template.');
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    try {
      await apiFetch(`/api/analysis-templates/${id}`, { method: 'DELETE' });
      if (selectedTemplateId === id) setSelectedTemplateId('');
      setTemplateNotice('Template deleted.');
      await loadTemplates();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not delete template.');
    }
  };

  const toggleChecklistItem = (item: string) => {
    setCheckedItems((prev) =>
      prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]
    );
  };

  const handleChartFile = (tf: TimeframeCode, file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setSubmitError(`${tf} chart must be PNG, JPEG, or WebP.`);
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setSubmitError(`${tf} chart exceeds 4 MB limit.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCharts((prev) => ({
          ...prev,
          [tf]: { timeframe: tf, fileName: file.name, dataUrl: reader.result as string },
        }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveChart = (tf: TimeframeCode) => {
    setCharts((prev) => {
      const next = { ...prev };
      delete next[tf];
      return next;
    });
    const el = fileInputRefs.current[tf];
    if (el) el.value = '';
  };

  const handleCsvFileUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setOhlcCsv(reader.result);
        setOhlcSummary(null);
        setOhlcError(null);
      }
    };
    reader.readAsText(file);
  };

  const handleParseCsv = async () => {
    if (!ohlcCsv.trim()) return;
    setOhlcParsing(true);
    setOhlcError(null);
    try {
      const summary = await apiFetch<OhlcParseSummary>('/api/ohlc/parse', {
        method: 'POST',
        body: JSON.stringify({ csvText: ohlcCsv }),
      });
      setOhlcSummary(summary);
    } catch (err) {
      setOhlcSummary(null);
      setOhlcError(err instanceof Error ? err.message : 'Unable to parse CSV.');
    } finally {
      setOhlcParsing(false);
    }
  };

  const handleAddEconEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    try {
      await apiFetch('/api/economic-events', {
        method: 'POST',
        body: JSON.stringify({
          event_time_utc: new Date(evTime).toISOString(),
          currency: evCurrency,
          title: evTitle.trim(),
          impact: evImpact,
          forecast_value: evForecast || null,
          previous_value: evPrevious || null,
          actual_value: evActual || null,
        }),
      });
      setEvTitle('');
      setEvForecast('');
      setEvPrevious('');
      setEvActual('');
      setShowEconForm(false);
      loadEconEvents();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not save economic event.');
    }
  };

  const handleDeleteEconEvent = async (id: string) => {
    try {
      await apiFetch(`/api/economic-events/${id}`, { method: 'DELETE' });
      loadEconEvents();
    } catch {
      // ignore
    }
  };

  const uploadedCharts = REQUIRED_TIMEFRAMES.map((tf) => charts[tf]).filter(
    (c): c is UploadedChart => Boolean(c)
  );
  const missingTfs = REQUIRED_TIMEFRAMES.filter((tf) => !charts[tf]);

  const handleRunAnalysis = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    setResult(null);
    const checklistNote =
      checkedItems.length > 0
        ? `\n\nPre-Trade ICT Checklist (${checkedItems.length}/${ICT_CHECKLIST_ITEMS.length} checked):\n${checkedItems.map((i) => `- [x] ${i}`).join('\n')}`
        : '';
    try {
      const response = await apiFetch<ParsedAnalysisResponse>('/api/analyses', {
        method: 'POST',
        body: JSON.stringify({
          instrument_id: instrumentId,
          contract,
          price_feed: priceFeed,
          analysis_time_utc: new Date(analysisTime).toISOString(),
          timezone,
          session_label: sessionLabel,
          notes: `${notes.trim()}${checklistNote}`.trim(),
          charts: uploadedCharts,
          ohlcCsv: ohlcCsv.trim(),
          ohlcTimeframe,
          includeEconomicEvents: includeEcon,
        }),
      });
      setResult(response);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      {!geminiConfigured && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-warning dark:border-dark-warning bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container flex flex-wrap items-center justify-between gap-gutter-sm font-body text-body-sm">
          <div className="flex items-center gap-gutter-sm">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              Live Gemini analysis is paused because <strong>GEMINI_API_KEY</strong> is not set in the server environment (Secrets panel or <code>.env</code>). No simulated outputs are generated.
            </span>
          </div>
          <button type="button" onClick={onNavigateSettings} className="font-label text-label-sm underline">
            Open Settings
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg items-start">
        {/* Left Input Workspace */}
        <form onSubmit={handleRunAnalysis} className="xl:col-span-5 flex flex-col gap-gutter-md">
          <section className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                  Market Context
                </h2>
                <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Select an instrument from PostgreSQL and specify the session metadata.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSaveTemplate((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px]"
              >
                <Bookmark className="w-3.5 h-3.5" /> Save Preset
              </button>
            </div>

            {/* Saved Analysis Templates Bar */}
            {(templates.length > 0 || showSaveTemplate) && (
              <div className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low space-y-2">
                {templates.length > 0 && (
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedTemplateId}
                      onChange={(e) => applyTemplate(e.target.value)}
                      aria-label="Load saved analysis template"
                      className="flex-1 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                    >
                      <option value="">Load saved preset...</option>
                      {templates.map((t) => (
                        <option key={t.template_id} value={t.template_id}>
                          {t.name} ({t.instrument_id} · {t.session_label || 'Session'})
                        </option>
                      ))}
                    </select>
                    {selectedTemplateId && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteTemplate(selectedTemplateId)}
                        aria-label="Delete selected template"
                        className="p-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant hover:text-light-bearish dark:hover:text-dark-bearish"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
                {showSaveTemplate && (
                  <div className="flex items-center gap-2">
                    <input
                      value={templateName}
                      onChange={(e) => setTemplateName(e.target.value)}
                      placeholder="Preset name (e.g. NQ NY AM Silver Bullet)"
                      className="flex-1 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                    />
                    <button
                      type="button"
                      disabled={templateName.trim().length < 2}
                      onClick={() => void handleSaveTemplate()}
                      className="px-3 py-1 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm disabled:opacity-50"
                    >
                      Save
                    </button>
                  </div>
                )}
                {templateNotice && (
                  <div className="font-mono text-[11px] text-light-bullish dark:text-dark-bullish">
                    {templateNotice}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-gutter-sm">
              <div>
                <label className="block font-label text-label-sm mb-1">Instrument</label>
                <select
                  value={instrumentId}
                  onChange={(e) => setInstrumentId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
                >
                  {instruments.map((inst) => (
                    <option key={inst.instrument_id} value={inst.instrument_id}>
                      {inst.instrument_id} — {inst.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Contract</label>
                <input
                  type="text"
                  value={contract}
                  onChange={(e) => setContract(e.target.value)}
                  placeholder="e.g. NQH2027"
                  className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Session</label>
                <select
                  value={sessionLabel}
                  onChange={(e) => setSessionLabel(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                >
                  <option value="Asian Range">Asian Range</option>
                  <option value="London Killzone">London Killzone</option>
                  <option value="NY AM Killzone">NY AM Killzone</option>
                  <option value="NY PM Session">NY PM Session</option>
                  <option value="Daily Review">Daily Review</option>
                </select>
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Price Feed</label>
                <input
                  type="text"
                  value={priceFeed}
                  onChange={(e) => setPriceFeed(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Analysis Time</label>
                <input
                  type="datetime-local"
                  value={analysisTime}
                  onChange={(e) => setAnalysisTime(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">Timezone</label>
                <input
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
                />
              </div>
            </div>

            <div>
              <label className="block font-label text-label-sm mb-1">Context Notes</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Key levels, dealing range observations, SMT notes, or questions..."
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>

            {/* Interactive ICT Pre-Trade Checklist (#10) */}
            <div className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
                  <CheckSquare className="w-3.5 h-3.5" /> ICT Pre-Trade Checklist
                </span>
                <span className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  {checkedItems.length}/{ICT_CHECKLIST_ITEMS.length}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-1">
                {ICT_CHECKLIST_ITEMS.map((item) => (
                  <label
                    key={item}
                    className="inline-flex items-center gap-2 cursor-pointer font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant"
                  >
                    <input
                      type="checkbox"
                      checked={checkedItems.includes(item)}
                      onChange={() => toggleChecklistItem(item)}
                      className="rounded border-light-outline-variant dark:border-dark-outline-variant"
                    />
                    <span
                      className={
                        checkedItems.includes(item)
                          ? 'text-light-on-surface dark:text-dark-on-surface'
                          : ''
                      }
                    >
                      {item}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </section>

          {/* Multi-Timeframe Chart Uploads */}
          <section className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between gap-gutter-sm">
              <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                Timeframe Charts ({uploadedCharts.length}/7)
              </h2>
              {missingTfs.length > 0 && (
                <span className="font-label text-label-sm text-light-warning dark:text-dark-warning">
                  Missing: {missingTfs.join(', ')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-2 gap-gutter-sm">
              {REQUIRED_TIMEFRAMES.map((tf) => {
                const uploaded = charts[tf];
                return (
                  <div
                    key={tf}
                    className="p-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between px-1">
                      <span className="font-mono text-mono-sm font-semibold">{tf}</span>
                      {uploaded && (
                        <button
                          type="button"
                          onClick={() => handleRemoveChart(tf)}
                          aria-label={`Remove ${tf} chart`}
                          className="text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-bearish dark:hover:text-dark-bearish"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {uploaded ? (
                      <img
                        src={uploaded.dataUrl}
                        alt={`${tf} chart`}
                        className="w-full h-16 object-cover rounded-sm border border-light-outline-variant dark:border-dark-outline-variant"
                      />
                    ) : (
                      <label className="h-16 rounded-sm border border-dashed border-light-outline-variant dark:border-dark-outline-variant flex flex-col items-center justify-center gap-0.5 cursor-pointer hover:bg-light-surface-container dark:hover:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        <Upload className="w-3.5 h-3.5" />
                        <span className="font-label text-label-sm">Upload PNG</span>
                        <input
                          ref={(el) => {
                            fileInputRefs.current[tf] = el;
                          }}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) => handleChartFile(tf, e.target.files?.[0])}
                        />
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Optional OHLC CSV Input */}
          <section className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-sm">
            <div className="flex items-center justify-between gap-gutter-sm">
              <div className="flex items-center gap-gutter-xs">
                <FileSpreadsheet className="w-4 h-4 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                  OHLC CSV Input (Optional)
                </h2>
              </div>
              <label className="font-label text-label-sm underline cursor-pointer">
                Load CSV File
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="sr-only"
                  onChange={(e) => handleCsvFileUpload(e.target.files?.[0])}
                />
              </label>
            </div>
            <div className="flex items-center gap-gutter-sm">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Timeframe:
              </span>
              <select
                value={ohlcTimeframe}
                onChange={(e) => setOhlcTimeframe(e.target.value as TimeframeCode)}
                className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                {REQUIRED_TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>{tf}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={!ohlcCsv.trim() || ohlcParsing}
                onClick={handleParseCsv}
                className="ml-auto px-gutter-sm py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm disabled:opacity-50"
              >
                {ohlcParsing ? 'Parsing...' : 'Validate CSV'}
              </button>
            </div>
            <textarea
              rows={3}
              value={ohlcCsv}
              onChange={(e) => {
                setOhlcCsv(e.target.value);
                setOhlcSummary(null);
              }}
              placeholder="timestamp,open,high,low,close,volume"
              className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
            />
            {ohlcError && (
              <p className="font-body text-body-sm text-light-bearish dark:text-dark-bearish">{ohlcError}</p>
            )}
            {ohlcSummary && (
              <div className="p-gutter-sm rounded bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm tabular-nums space-y-0.5">
                <div>{ohlcSummary.rowCount} valid rows · Range: {ohlcSummary.periodLow} – {ohlcSummary.periodHigh}</div>
                <div>Open: {ohlcSummary.firstOpen} → Close: {ohlcSummary.lastClose} (Net: {ohlcSummary.netChange})</div>
                {ohlcSummary.validationIssues.length > 0 && (
                  <div className="text-light-warning dark:text-dark-warning">
                    {ohlcSummary.validationIssues.length} warning(s) flagged
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Economic Context (Forex Factory Auto-Sync + Manual DB Entry) */}
          <section className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-sm">
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
              <div className="flex items-center gap-gutter-xs">
                <Calendar className="w-4 h-4 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                  Economic Events (Forex Factory)
                </h2>
              </div>
              <div className="flex items-center gap-gutter-sm">
                <button
                  type="button"
                  disabled={syncingFf}
                  onClick={() => void handleSyncForexFactory()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px] hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${syncingFf ? 'animate-spin' : ''}`} />
                  {syncingFf ? 'Syncing...' : 'Sync Now'}
                </button>
                <label className="flex items-center gap-1.5 font-label text-label-sm">
                  <input
                    type="checkbox"
                    checked={includeEcon}
                    onChange={(e) => setIncludeEcon(e.target.checked)}
                  />
                  Include
                </label>
              </div>
            </div>
            <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {econMessage || 'Auto-syncs weekly economic events from Forex Factory every 4 hours.'}
              {ffSyncState?.lastSyncedAt && (
                <span className="ml-1 font-mono text-[11px]">
                  · Last sync: {formatUtcDateTime(ffSyncState.lastSyncedAt)}
                </span>
              )}
            </p>
            {econNotice && (
              <div className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-[11px] text-light-on-surface dark:text-dark-on-surface">
                {econNotice}
              </div>
            )}
            <div className="flex flex-wrap justify-between items-center gap-2">
              <div className="flex items-center gap-1">
                {(['ALL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setEconImpactFilter(lvl)}
                    className={`px-2 py-0.5 rounded border font-mono text-[10px] ${
                      econImpactFilter === lvl
                        ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary border-transparent'
                        : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
                <span className="ml-1 font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  {econEvents.filter((ev) => econImpactFilter === 'ALL' || ev.impact === econImpactFilter).length} shown
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowEconForm((v) => !v)}
                className="inline-flex items-center gap-1 font-label text-label-sm underline"
              >
                <Plus className="w-3.5 h-3.5" /> Add Manual
              </button>
            </div>

            {showEconForm && (
              <div className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low grid grid-cols-2 gap-gutter-xs">
                <input
                  type="text"
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  placeholder="Event title (e.g. US CPI m/m)"
                  className="col-span-2 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                />
                <input
                  type="datetime-local"
                  value={evTime}
                  onChange={(e) => setEvTime(e.target.value)}
                  className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                />
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={evCurrency}
                    onChange={(e) => setEvCurrency(e.target.value.toUpperCase())}
                    maxLength={5}
                    className="w-16 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                  />
                  <select
                    value={evImpact}
                    onChange={(e) => setEvImpact(e.target.value as 'HIGH' | 'MEDIUM' | 'LOW')}
                    className="flex-1 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                  >
                    <option value="HIGH">HIGH</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="LOW">LOW</option>
                  </select>
                </div>
                <input
                  type="text"
                  value={evForecast}
                  onChange={(e) => setEvForecast(e.target.value)}
                  placeholder="Forecast"
                  className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                />
                <input
                  type="text"
                  value={evPrevious}
                  onChange={(e) => setEvPrevious(e.target.value)}
                  placeholder="Previous"
                  className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                />
                <input
                  type="text"
                  value={evActual}
                  onChange={(e) => setEvActual(e.target.value)}
                  placeholder="Actual (optional)"
                  className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                />
                <button
                  type="button"
                  onClick={handleAddEconEvent}
                  className="px-2 py-1 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm"
                >
                  Save Event
                </button>
              </div>
            )}

            {econEvents.length > 0 && (
              <div className="border-t border-light-outline-variant dark:border-dark-outline-variant max-h-52 overflow-y-auto overflow-x-auto">
                <table className="w-full text-left border-collapse font-body text-[12px]">
                  <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                    {econEvents
                      .filter((ev) => econImpactFilter === 'ALL' || ev.impact === econImpactFilter)
                      .slice(0, 30)
                      .map((ev) => {
                        const impactCls =
                          ev.impact === 'HIGH'
                            ? 'text-light-bearish dark:text-dark-bearish'
                            : ev.impact === 'MEDIUM'
                              ? 'text-light-warning dark:text-dark-warning'
                              : 'text-light-on-surface-variant dark:text-dark-on-surface-variant';
                        return (
                          <tr key={ev.event_id} className="align-top">
                            <td className="py-1.5 pr-2 whitespace-nowrap font-mono text-[10px]">
                              <span className={`font-semibold ${impactCls}`}>[{ev.impact}]</span>{' '}
                              <span>{ev.currency}</span>
                            </td>
                            <td className="py-1.5 pr-2 min-w-0">
                              <div className="leading-snug">
                                <span>{ev.title}</span>
                                <span className="ml-1.5 font-mono text-[10px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                                  ({ev.source === 'forexfactory' ? 'FF' : 'manual'})
                                </span>
                              </div>
                              <div className="font-mono text-[10px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                                {formatUtcDateTime(ev.event_time_utc)}
                                {ev.forecast_value ? ` · F: ${ev.forecast_value}` : ''}
                                {ev.previous_value ? ` · P: ${ev.previous_value}` : ''}
                                {ev.actual_value ? ` · A: ${ev.actual_value}` : ''}
                              </div>
                            </td>
                            <td className="py-1.5 pl-1 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeleteEconEvent(ev.event_id)}
                                aria-label="Delete event"
                                className="text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-bearish dark:hover:text-dark-bearish shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {submitError && (
            <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
              {submitError}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !geminiConfigured}
            className="w-full py-gutter-sm px-gutter-md rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-lg inline-flex items-center justify-center gap-gutter-sm disabled:opacity-50"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            {submitting ? 'Running Top-Down ICT Analysis...' : 'Run ICT Analysis & Save Snapshot'}
          </button>
        </form>

        {/* Right Output Panel */}
        <section className="xl:col-span-7 flex flex-col gap-gutter-md">
          {!result && !submitting && (
            <div className="p-gutter-xl rounded-md border border-dashed border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-center flex flex-col items-center justify-center min-h-[420px] gap-gutter-sm">
              <h3 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                Structured Top-Down ICT Output
              </h3>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-md">
                Upload your timeframe charts (and optional OHLC CSV), then submit to run Gemini with your approved ICT Knowledge Base. Results are saved immutably in PostgreSQL.
              </p>
              <p className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Possible decisions: VALID_SETUP · NO_TRADE · INSUFFICIENT_DATA
              </p>
            </div>
          )}

          {submitting && (
            <div className="p-gutter-xl rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-center flex flex-col items-center justify-center min-h-[420px] gap-gutter-md">
              <Loader2 className="w-8 h-8 animate-spin text-light-on-surface-variant dark:text-dark-on-surface-variant" />
              <div className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface">
                Retrieving approved ICT knowledge and analyzing supplied charts...
              </div>
            </div>
          )}

          {result && (
            <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-lg">
              <div className="flex flex-wrap items-start justify-between gap-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant pb-gutter-md">
                <div>
                  <div className="flex items-center gap-gutter-sm">
                    <h3 className="font-headline text-headline-lg font-mono">
                      {result.parsedOutput.instrument}
                    </h3>
                    <StatusBadge status={result.parsedOutput.analysis_status} />
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant mt-1">
                    Bias: <strong className="font-mono">{result.parsedOutput.directional_bias}</strong>
                    {result.parsedOutput.setup_type ? ` · Setup: ${result.parsedOutput.setup_type}` : ''}
                    {` · Retrieval: ${result.retrievalMode}`}
                  </p>
                </div>
                <div className="flex items-center gap-gutter-sm">
                  <button
                    type="button"
                    onClick={() => onOpenAnalysis(result.analysisId)}
                    className="px-gutter-sm py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm"
                  >
                    Open in History
                  </button>
                  {result.plan && result.parsedOutput.side && (
                    <button
                      type="button"
                      onClick={() =>
                        onLogExecution({
                          plan_id: result.plan!.plan_id,
                          analysis_id: result.analysisId,
                          instrument_id: instrumentId,
                          direction: result.parsedOutput.side!,
                          setup_type: result.parsedOutput.setup_type || '',
                          session_label: sessionLabel,
                          planned_entry: result.parsedOutput.entry?.min ?? null,
                          planned_stop_loss: result.parsedOutput.stop_loss,
                        })
                      }
                      className="px-gutter-sm py-1.5 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm"
                    >
                      Log Execution
                    </button>
                  )}
                </div>
              </div>

              <StructuredAnalysisView
                instrument={result.parsedOutput.instrument}
                decision={result.parsedOutput.analysis_status}
                directionalBias={result.parsedOutput.directional_bias}
                setupType={result.parsedOutput.setup_type}
                side={result.parsedOutput.side}
                entryMin={result.parsedOutput.entry?.min ?? null}
                entryMax={result.parsedOutput.entry?.max ?? null}
                stopLoss={result.parsedOutput.stop_loss}
                target1={result.parsedOutput.take_profit_levels?.[0]?.price ?? null}
                target2={result.parsedOutput.take_profit_levels?.[1]?.price ?? null}
                target3={result.parsedOutput.take_profit_levels?.[2]?.price ?? null}
                rrComputation={result.rrComputation}
                higherTimeframeContext={result.parsedOutput.higher_timeframe_context}
                marketStructure={result.parsedOutput.market_structure}
                intermediateTimeframeAnalysis={result.parsedOutput.intermediate_timeframe_analysis}
                lowerTimeframeConfirmation={result.parsedOutput.lower_timeframe_confirmation}
                liquidityObservations={result.parsedOutput.liquidity_observations ?? []}
                pdArrays={result.parsedOutput.pd_arrays ?? []}
                evidenceFor={result.parsedOutput.evidence_for ?? []}
                evidenceAgainst={result.parsedOutput.evidence_against ?? []}
                missingInformation={result.parsedOutput.missing_information ?? []}
                invalidationConditions={result.parsedOutput.invalidation_conditions ?? []}
                bullishScenario={result.parsedOutput.bullish_scenario ?? null}
                bearishScenario={result.parsedOutput.bearish_scenario ?? null}
                reasoning={result.parsedOutput.reasoning}
                exitGuidance={result.parsedOutput.exit_guidance}
                retrievalMode={result.retrievalMode}
                retrievedSources={result.retrievedSources ?? []}
              />
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
