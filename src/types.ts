export type RouteId =
  | 'dashboard'
  | 'market-analysis'
  | 'analysis-history'
  | 'trading-journal'
  | 'performance'
  | 'knowledge-base'
  | 'settings';

export type SetupDecision = 'VALID_SETUP' | 'NO_TRADE' | 'INSUFFICIENT_DATA' | 'PASS';
export type DirectionalBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNCLEAR';
export type ExecutionStatus = 'TAKEN' | 'SKIPPED' | 'MISSED' | 'CANCELLED';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type KnowledgeLabel = 'source_statement' | 'structured_interpretation' | 'unverified';
export type TimeframeCode = '1D' | '4H' | '1H' | '15m' | '5m' | '3m' | '1m';

export interface Instrument {
  instrument_id: string;
  name: string;
  asset_type: string;
  exchange: string;
  tick_size: number;
  point_value: number;
  tick_value: number;
  timezone: string;
}

export interface ComputedPerformanceMetrics {
  totalRecorded: number;
  takenTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakevenTrades: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyR: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  netPnlUsd: number;
  netR: number;
  maxDrawdownUsd: number;
  maxDrawdownR: number;
  equityCurve: Array<{ date: string; tradeId: string; cumUsd: number; cumR: number }>;
  monthlyPerformance: Array<{ month: string; netR: number; netUsd: number; count: number }>;
  bySetup: Array<{
    setupType: string;
    count: number;
    wins: number;
    winRatePct: number;
    netR: number;
    netUsd: number;
  }>;
  byInstrument: Array<{
    instrument: string;
    count: number;
    wins: number;
    winRatePct: number;
    netR: number;
    netUsd: number;
  }>;
}

export interface AnalysisListItem {
  analysis_id: string;
  instrument_id: string;
  contract: string | null;
  price_feed: string | null;
  analysis_time_utc: string;
  timezone: string;
  session_label: string | null;
  notes: string | null;
  model_version: string | null;
  prompt_version: string | null;
  rule_version: string | null;
  status: string;
  created_at: string;
  output_id: string | null;
  bias: DirectionalBias | null;
  setup_status: string | null;
  decision: SetupDecision | null;
  cost_usd: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number | null;
  plan_id: string | null;
  side: 'LONG' | 'SHORT' | null;
  entry_min: number | null;
  entry_max: number | null;
  stop_loss: number | null;
  target_1: number | null;
  target_2: number | null;
  target_3: number | null;
  risk_reward_json: RiskRewardComputation | null;
  evaluation_count: number;
}

export interface RiskRewardComputation {
  side: 'LONG' | 'SHORT';
  entryMid: number;
  stopLoss: number;
  riskPoints: number;
  riskTicks: number | null;
  riskUsdPerContract: number | null;
  targets: Array<{
    label: string;
    price: number;
    rewardPoints: number;
    rewardTicks: number | null;
    rewardUsdPerContract: number | null;
    rrRatio: number | null;
  }>;
  validationErrors: string[];
}

export interface ScenarioBlock {
  condition: string;
  target: string;
  invalidation: string;
}

export interface AnalysisScenariosJson {
  higher_timeframe_context?: string;
  market_structure?: string;
  liquidity_observations?: string[];
  pd_arrays?: string[];
  intermediate_timeframe_analysis?: string;
  lower_timeframe_confirmation?: string;
  setup_type?: string | null;
  invalidation_conditions?: string[];
  reasoning?: string;
  knowledge_sources?: string[];
  bullish_scenario?: ScenarioBlock;
  bearish_scenario?: ScenarioBlock;
  exit_guidance?: string;
  retrieval_mode?: string;
  retrieved_sources?: Array<{
    chunk_id: string;
    source_title: string;
    lesson_title: string;
    creator: string;
    lesson_url: string | null;
    knowledge_label: string;
  }>;
}

export interface AnalysisDetailResponse {
  session: {
    analysis_id: string;
    instrument_id: string;
    contract: string | null;
    price_feed: string | null;
    analysis_time_utc: string;
    timezone: string;
    session_label: string | null;
    notes: string | null;
    model_version: string | null;
    prompt_version: string | null;
    rule_version: string | null;
    status: string;
    created_at: string;
  };
  outputs: Array<{
    output_id: string;
    bias: DirectionalBias;
    setup_status: string;
    decision: SetupDecision;
    evidence_for: string[];
    evidence_against: string[];
    missing_data: string[];
    scenarios_json: AnalysisScenariosJson;
    retrieved_chunk_ids: string[] | null;
    model_version: string | null;
    prompt_version: string | null;
    rule_version: string | null;
    tokens_in: number | null;
    tokens_out: number | null;
    cost_usd: number | null;
    latency_ms: number | null;
    generated_at: string;
  }>;
  plans: Array<{
    plan_id: string;
    side: 'LONG' | 'SHORT';
    entry_min: number | null;
    entry_max: number | null;
    stop_loss: number | null;
    target_1: number | null;
    target_2: number | null;
    target_3: number | null;
    invalidation: string | null;
    risk_reward_json: RiskRewardComputation | null;
    rationale: string | null;
    validation_errors: string[];
    created_at: string;
  }>;
  charts: Array<{
    chart_id: string;
    timeframe: string;
    file_reference: string;
    sha256: string;
    capture_time_utc: string | null;
    data_source: string | null;
    resolution: string | null;
    validation_status: string | null;
    has_image?: boolean;
  }>;
  marketDataInputs: Array<{
    data_id: string;
    format: string;
    source: string;
    timeframe: string;
    file_reference: string;
    validation_status: string;
  }>;
  evaluations: Array<{
    evaluation_id: string;
    dataset_split: 'dev' | 'val' | 'forward';
    outcome: string;
    target_sequence: string | null;
    stop_sequence: string | null;
    price_error_ticks: number | null;
    rule_adherence: string | null;
    no_trade_quality: string | null;
    review_notes: string | null;
    evaluated_at: string;
  }>;
  linkedTrades: JournalTrade[];
}

export interface PartialExit {
  price: number;
  percent: number;
  note?: string;
}

export interface JournalTrade {
  trade_id: string;
  plan_id: string | null;
  analysis_id?: string | null;
  instrument_id: string | null;
  direction: 'LONG' | 'SHORT' | null;
  setup_type: string | null;
  session_label: string | null;
  execution_status: ExecutionStatus;
  actual_entry: number | null;
  actual_exit: number | null;
  planned_stop_loss: number | null;
  partial_exits_json: PartialExit[] | null;
  fees_usd: number | null;
  slippage_ticks: number | null;
  result_r: number | null;
  result_usd: number | null;
  quantity: number | null;
  notes: string | null;
  trade_date: string;
  recorded_at: string;
  plan_side?: 'LONG' | 'SHORT' | null;
  plan_entry_min?: number | null;
  plan_entry_max?: number | null;
  plan_stop_loss?: number | null;
  plan_target_1?: number | null;
}

export interface DashboardResponse {
  period: string;
  metrics: ComputedPerformanceMetrics;
  counts: {
    total_analyses: number;
    approved_sources: number;
    approved_chunks: number;
    total_evaluations: number;
  };
  recentAnalyses: Array<{
    analysis_id: string;
    instrument_id: string;
    contract: string | null;
    analysis_time_utc: string;
    session_label: string | null;
    status: string;
    bias: DirectionalBias | null;
    setup_status: string | null;
    decision: SetupDecision | null;
    side: 'LONG' | 'SHORT' | null;
    plan_id: string | null;
    entry_min: number | null;
    entry_max: number | null;
    stop_loss: number | null;
  }>;
  recentTrades: JournalTrade[];
  geminiConfigured: boolean;
}

export interface KnowledgeSource {
  source_id: string;
  title: string;
  creator: string;
  url: string | null;
  source_type: string;
  approval_status: ApprovalStatus;
  notes: string | null;
  date_added: string;
  lesson_count: number;
  chunk_count: number;
}

export interface ExtractedPrinciple {
  exact_quote: string;
  timestamp: string | null;
  category: string;
  extraction_method: 'gemini_verbatim' | 'deterministic_verbatim';
}

export interface ExecutedToolAction {
  name: string;
  summary: string;
  ok: boolean;
  data?: unknown;
}

export interface PendingToolConfirmation {
  id: string;
  name: string;
  args: Record<string, unknown>;
  preview: string;
}

export interface AssistantAttachmentPayload {
  kind: 'image' | 'text';
  fileName: string;
  mimeType: string;
  data: string;
}

export interface AssistantThread {
  thread_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
}

export interface AssistantMessageRecord {
  message_id: string;
  thread_id: string;
  role: 'user' | 'assistant';
  content: string;
  actions_json?: ExecutedToolAction[] | null;
  attachment_meta_json?: Array<{ fileName: string; kind: 'image' | 'text'; mimeType: string }> | null;
  created_at: string;
}

export interface AnalysisTemplate {
  template_id: string;
  name: string;
  instrument_id: string;
  contract: string | null;
  price_feed: string | null;
  session_label: string | null;
  timezone: string;
  default_notes: string | null;
  created_at: string;
}

export interface EvaluationAnalytics {
  totalEvaluated: number;
  validSetupEvaluated: number;
  validSetupHits: number;
  validSetupStops: number;
  validSetupHitRatePct: number | null;
  noTradeEvaluated: number;
  correctNoTradeCount: number;
  correctNoTradeRatePct: number | null;
  byRuleAdherence: Array<{ label: string; count: number }>;
  byTargetSequence: Array<{ label: string; count: number }>;
  byDatasetSplit: Array<{ split: string; count: number; hits: number; stops: number }>;
}

export interface AiHealthCheckResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  error?: string;
}

export interface CsvImportSummary {
  imported: number;
  skipped: number;
  errors: string[];
}

export interface KnowledgeLesson {
  lesson_id: string;
  source_id: string;
  title: string;
  lesson_url: string | null;
  playlist: string | null;
  transcript_reference: string | null;
  lesson_date: string | null;
  metadata_json: {
    category?: string;
    file_name?: string;
    core_principles?: ExtractedPrinciple[];
    extraction_method?: 'gemini_verbatim' | 'deterministic_verbatim';
  } | null;
  created_at: string;
  source_title: string;
  creator: string;
  source_approval_status: ApprovalStatus;
  chunk_count: number;
  embedded_count: number;
}

export interface KnowledgeChunkItem {
  chunk_id: string;
  lesson_id: string;
  content: string;
  timestamp_start: string | null;
  timestamp_end: string | null;
  concept_tags: string[];
  timeframe_tags: string[];
  knowledge_label: KnowledgeLabel;
  approval_status: ApprovalStatus;
  is_embedded: boolean;
  created_at: string;
  lesson_title: string;
  lesson_url: string | null;
  source_title: string;
  creator: string;
}

export interface KnowledgeSummary {
  approved_sources: number;
  pending_sources: number;
  rejected_sources: number;
  total_lessons: number;
  total_chunks: number;
  approved_chunks: number;
  embedded_chunks: number;
}

export interface EconomicEvent {
  event_id: string;
  event_time_utc: string;
  currency: string;
  title: string;
  impact: 'LOW' | 'MEDIUM' | 'HIGH';
  source: string;
  actual_value: string | null;
  forecast_value: string | null;
  previous_value: string | null;
  notes: string | null;
  retrieved_at_utc: string;
}

export interface OhlcParseSummary {
  rowCount: number;
  startTimestamp: string;
  endTimestamp: string;
  periodHigh: number;
  periodLow: number;
  firstOpen: number;
  lastClose: number;
  netChange: number;
  averageRange: number;
  recentRows: Array<{
    timestamp: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
  }>;
  validationIssues: string[];
}

export interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export interface AppSettingsRecord {
  workspaceName: string;
  defaultInstrument: string;
  defaultTimezone: string;
  analysisModel: string;
  learningModel: string;
  monthlyBudgetUsd: number;
  budgetWarningPct: number;
  customPricing: Record<string, ModelPricing>;
}

export interface ForexFactorySyncState {
  lastSyncedAt: string | null;
  lastError: string | null;
  lastInserted: number;
  lastUpdated: number;
  lastTotalFetched: number;
}

export interface SettingsResponse {
  settings: AppSettingsRecord;
  integrations: {
    geminiConfigured: boolean;
    embeddingModel: string;
    promptVersion: string;
    ruleVersion: string;
    databaseConnected: boolean;
    pgvectorEnabled: boolean;
    forexFactoryConfigured?: boolean;
    forexFactoryLastSync?: string | null;
    myfxbookConfigured: boolean;
    githubConfigured: boolean;
  };
}

export interface UsageResponse {
  totals: {
    total_requests: number;
    tokens_in: number;
    tokens_out: number;
    total_tokens: number;
    estimated_cost_usd: number;
    error_count: number;
  };
  month: {
    month_requests: number;
    month_tokens: number;
    month_cost_usd: number;
    budgetUsd: number;
    warningThresholdPct: number;
    budgetUsedPct: number;
    warningTriggered: boolean;
  };
  byModel: Array<{
    model_id: string;
    requests: number;
    tokens_in: number;
    tokens_out: number;
    estimated_cost_usd: number;
  }>;
  logs: Array<{
    usage_id: string;
    request_type: string;
    model_id: string;
    provider: string;
    tokens_in: number;
    tokens_out: number;
    total_tokens: number;
    estimated_cost_usd: number;
    latency_ms: number | null;
    status: string;
    error_message: string | null;
    created_at: string;
  }>;
  pricingNote: string;
}

export interface PrefillJournalPlan {
  plan_id: string;
  analysis_id: string;
  instrument_id: string;
  direction: 'LONG' | 'SHORT';
  setup_type: string;
  session_label: string;
  planned_entry: number | null;
  planned_stop_loss: number | null;
}

export function safeExternalHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}
