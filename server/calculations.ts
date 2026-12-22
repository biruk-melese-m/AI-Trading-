export interface InstrumentSpec {
  instrument_id: string;
  tick_size: number;
  point_value: number;
  tick_value: number;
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

export function computeRiskReward(params: {
  side: 'LONG' | 'SHORT';
  entryMin: number;
  entryMax?: number | null;
  stopLoss: number;
  targets: Array<{ label: string; price: number }>;
  instrument?: InstrumentSpec | null;
}): RiskRewardComputation {
  const errors: string[] = [];
  const entryMid =
    params.entryMax !== undefined && params.entryMax !== null
      ? (params.entryMin + params.entryMax) / 2
      : params.entryMin;

  if (!Number.isFinite(entryMid) || !Number.isFinite(params.stopLoss)) {
    errors.push('Entry and stop loss must be valid finite numbers.');
  }

  const rawRisk = params.side === 'LONG' ? entryMid - params.stopLoss : params.stopLoss - entryMid;
  if (rawRisk <= 0) {
    errors.push(
      params.side === 'LONG'
        ? 'For a LONG setup, stop loss must be strictly below entry.'
        : 'For a SHORT setup, stop loss must be strictly above entry.'
    );
  }

  const riskPoints = Math.abs(rawRisk);
  const tickSize = params.instrument?.tick_size;
  const pointValue = params.instrument?.point_value;

  const riskTicks = tickSize && tickSize > 0 ? Number((riskPoints / tickSize).toFixed(2)) : null;
  const riskUsdPerContract =
    pointValue && pointValue > 0 ? Number((riskPoints * pointValue).toFixed(2)) : null;

  const computedTargets = params.targets
    .filter((t) => Number.isFinite(t.price))
    .map((t) => {
      const rawReward = params.side === 'LONG' ? t.price - entryMid : entryMid - t.price;
      if (rawReward <= 0) {
        errors.push(`${t.label} (${t.price}) must be on the profitable side of entry (${entryMid}).`);
      }
      const rewardPoints = Number(rawReward.toFixed(4));
      const rewardTicks =
        tickSize && tickSize > 0 ? Number((rawReward / tickSize).toFixed(2)) : null;
      const rewardUsdPerContract =
        pointValue && pointValue > 0 ? Number((rawReward * pointValue).toFixed(2)) : null;
      const rrRatio = rawRisk > 0 ? Number((rawReward / rawRisk).toFixed(2)) : null;

      return {
        label: t.label,
        price: t.price,
        rewardPoints,
        rewardTicks,
        rewardUsdPerContract,
        rrRatio,
      };
    });

  return {
    side: params.side,
    entryMid: Number(entryMid.toFixed(4)),
    stopLoss: params.stopLoss,
    riskPoints: Number(riskPoints.toFixed(4)),
    riskTicks,
    riskUsdPerContract,
    targets: computedTargets,
    validationErrors: errors,
  };
}

export interface PartialExitInput {
  price: number;
  percent: number; // 0..100
  note?: string;
}

export function computeTradeResult(params: {
  direction: 'LONG' | 'SHORT';
  actualEntry: number;
  plannedStopLoss?: number | null;
  partialExits?: PartialExitInput[];
  actualExit?: number | null;
  feesUsd?: number;
  quantity?: number;
  pointValue?: number | null;
}): {
  weightedExit: number | null;
  resultR: number | null;
  resultUsd: number | null;
} {
  const { direction, actualEntry, plannedStopLoss, actualExit } = params;
  const partials = Array.isArray(params.partialExits) ? params.partialExits : [];
  const fees = Number.isFinite(params.feesUsd) ? Number(params.feesUsd) : 0;
  const qty = Number.isFinite(params.quantity) && (params.quantity ?? 0) > 0 ? Number(params.quantity) : 1;

  let totalWeight = 0;
  let weightedSum = 0;
  for (const p of partials) {
    if (Number.isFinite(p.price) && Number.isFinite(p.percent) && p.percent > 0) {
      totalWeight += p.percent;
      weightedSum += p.price * p.percent;
    }
  }
  if (actualExit !== undefined && actualExit !== null && Number.isFinite(actualExit)) {
    const remaining = Math.max(0, 100 - totalWeight);
    if (remaining > 0) {
      weightedSum += actualExit * remaining;
      totalWeight += remaining;
    } else if (totalWeight === 0) {
      weightedSum = actualExit * 100;
      totalWeight = 100;
    }
  }

  if (totalWeight <= 0) {
    return { weightedExit: null, resultR: null, resultUsd: null };
  }

  const weightedExit = Number((weightedSum / totalWeight).toFixed(4));
  const pnlPoints =
    direction === 'LONG' ? weightedExit - actualEntry : actualEntry - weightedExit;

  let resultR: number | null = null;
  if (
    plannedStopLoss !== undefined &&
    plannedStopLoss !== null &&
    Number.isFinite(plannedStopLoss)
  ) {
    const riskPoints =
      direction === 'LONG' ? actualEntry - plannedStopLoss : plannedStopLoss - actualEntry;
    if (Math.abs(riskPoints) > 0) {
      resultR = Number((pnlPoints / Math.abs(riskPoints)).toFixed(2));
    }
  }

  let resultUsd: number | null = null;
  if (params.pointValue && params.pointValue > 0) {
    resultUsd = Number((pnlPoints * params.pointValue * qty - fees).toFixed(2));
  }

  return { weightedExit, resultR, resultUsd };
}

export interface ParsedOhlcRow {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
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
  recentRows: ParsedOhlcRow[];
  validationIssues: string[];
}

export function parseOhlcCsv(csvText: string): OhlcParseSummary {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error('CSV must include a header row and at least one OHLC data row.');
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/['"]/g, ''));
  const findIdx = (names: string[]) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

  const timeIdx = findIdx(['time', 'date', 'timestamp']);
  const openIdx = findIdx(['open']);
  const highIdx = findIdx(['high']);
  const lowIdx = findIdx(['low']);
  const closeIdx = findIdx(['close']);
  const volIdx = findIdx(['volume', 'vol']);

  if (openIdx === -1 || highIdx === -1 || lowIdx === -1 || closeIdx === -1) {
    throw new Error('CSV header must contain open, high, low, and close columns.');
  }

  const rows: ParsedOhlcRow[] = [];
  const validationIssues: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/['"]/g, ''));
    const open = Number(cols[openIdx]);
    const high = Number(cols[highIdx]);
    const low = Number(cols[lowIdx]);
    const close = Number(cols[closeIdx]);

    if (![open, high, low, close].every(Number.isFinite)) {
      validationIssues.push(`Row ${i + 1}: non-numeric OHLC value skipped.`);
      continue;
    }
    if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) {
      validationIssues.push(`Row ${i + 1}: OHLC inconsistency (high/low bounds).`);
    }

    rows.push({
      timestamp: timeIdx >= 0 ? cols[timeIdx] || `Row ${i}` : `Row ${i}`,
      open,
      high,
      low,
      close,
      volume: volIdx >= 0 && Number.isFinite(Number(cols[volIdx])) ? Number(cols[volIdx]) : undefined,
    });
  }

  if (rows.length === 0) {
    throw new Error('No valid numeric OHLC rows were found in the CSV.');
  }

  const periodHigh = Math.max(...rows.map((r) => r.high));
  const periodLow = Math.min(...rows.map((r) => r.low));
  const avgRange = rows.reduce((s, r) => s + (r.high - r.low), 0) / rows.length;

  return {
    rowCount: rows.length,
    startTimestamp: rows[0].timestamp,
    endTimestamp: rows[rows.length - 1].timestamp,
    periodHigh: Number(periodHigh.toFixed(4)),
    periodLow: Number(periodLow.toFixed(4)),
    firstOpen: rows[0].open,
    lastClose: rows[rows.length - 1].close,
    netChange: Number((rows[rows.length - 1].close - rows[0].open).toFixed(4)),
    averageRange: Number(avgRange.toFixed(4)),
    recentRows: rows.slice(-25),
    validationIssues: validationIssues.slice(0, 10),
  };
}

export interface TradeAnalyticsRow {
  trade_id: string;
  instrument_id: string | null;
  setup_type: string | null;
  direction: string | null;
  execution_status: string;
  result_r: number | null;
  result_usd: number | null;
  trade_date: string;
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
  bySetup: Array<{ setupType: string; count: number; wins: number; winRatePct: number; netR: number; netUsd: number }>;
  byInstrument: Array<{ instrument: string; count: number; wins: number; winRatePct: number; netR: number; netUsd: number }>;
}

export function computePerformanceMetrics(trades: TradeAnalyticsRow[]): ComputedPerformanceMetrics {
  const taken = trades
    .filter((t) => t.execution_status === 'TAKEN')
    .sort((a, b) => new Date(a.trade_date).getTime() - new Date(b.trade_date).getTime());

  const closedWithR = taken.filter((t) => t.result_r !== null && Number.isFinite(t.result_r));
  const wins = closedWithR.filter((t) => (t.result_r ?? 0) > 0);
  const losses = closedWithR.filter((t) => (t.result_r ?? 0) < 0);
  const breakevens = closedWithR.filter((t) => (t.result_r ?? 0) === 0);

  const grossWinR = wins.reduce((s, t) => s + (t.result_r ?? 0), 0);
  const grossLossAbsR = Math.abs(losses.reduce((s, t) => s + (t.result_r ?? 0), 0));

  const winRatePct =
    closedWithR.length > 0 ? Number(((wins.length / closedWithR.length) * 100).toFixed(1)) : null;

  const profitFactor =
    grossLossAbsR > 0 ? Number((grossWinR / grossLossAbsR).toFixed(2)) : grossWinR > 0 ? null : null;

  const netR = Number(closedWithR.reduce((s, t) => s + (t.result_r ?? 0), 0).toFixed(2));
  const netPnlUsd = Number(taken.reduce((s, t) => s + (t.result_usd ?? 0), 0).toFixed(2));

  const expectancyR = closedWithR.length > 0 ? Number((netR / closedWithR.length).toFixed(2)) : null;
  const avgWinR = wins.length > 0 ? Number((grossWinR / wins.length).toFixed(2)) : null;
  const avgLossR = losses.length > 0 ? Number((-grossLossAbsR / losses.length).toFixed(2)) : null;

  let cumUsd = 0;
  let cumR = 0;
  let peakUsd = 0;
  let peakR = 0;
  let maxDrawdownUsd = 0;
  let maxDrawdownR = 0;

  const equityCurve: ComputedPerformanceMetrics['equityCurve'] = [];
  const monthlyMap = new Map<string, { netR: number; netUsd: number; count: number }>();
  const setupMap = new Map<string, { count: number; wins: number; netR: number; netUsd: number }>();
  const instMap = new Map<string, { count: number; wins: number; netR: number; netUsd: number }>();

  for (const t of taken) {
    const r = t.result_r ?? 0;
    const usd = t.result_usd ?? 0;
    cumR = Number((cumR + r).toFixed(2));
    cumUsd = Number((cumUsd + usd).toFixed(2));
    if (cumR > peakR) peakR = cumR;
    if (cumUsd > peakUsd) peakUsd = cumUsd;
    const ddR = cumR - peakR;
    const ddUsd = cumUsd - peakUsd;
    if (ddR < maxDrawdownR) maxDrawdownR = Number(ddR.toFixed(2));
    if (ddUsd < maxDrawdownUsd) maxDrawdownUsd = Number(ddUsd.toFixed(2));

    const d = new Date(t.trade_date);
    const shortDate = Number.isNaN(d.getTime())
      ? t.trade_date.slice(0, 10)
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const monthKey = Number.isNaN(d.getTime())
      ? t.trade_date.slice(0, 7)
      : d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });

    equityCurve.push({ date: shortDate, tradeId: t.trade_id.slice(0, 8), cumUsd, cumR });

    const m = monthlyMap.get(monthKey) ?? { netR: 0, netUsd: 0, count: 0 };
    m.netR = Number((m.netR + r).toFixed(2));
    m.netUsd = Number((m.netUsd + usd).toFixed(2));
    m.count += 1;
    monthlyMap.set(monthKey, m);

    const setupKey = t.setup_type?.trim() || 'Unspecified';
    const s = setupMap.get(setupKey) ?? { count: 0, wins: 0, netR: 0, netUsd: 0 };
    s.count += 1;
    if (r > 0) s.wins += 1;
    s.netR = Number((s.netR + r).toFixed(2));
    s.netUsd = Number((s.netUsd + usd).toFixed(2));
    setupMap.set(setupKey, s);

    const instKey = t.instrument_id?.trim() || 'Unknown';
    const ins = instMap.get(instKey) ?? { count: 0, wins: 0, netR: 0, netUsd: 0 };
    ins.count += 1;
    if (r > 0) ins.wins += 1;
    ins.netR = Number((ins.netR + r).toFixed(2));
    ins.netUsd = Number((ins.netUsd + usd).toFixed(2));
    instMap.set(instKey, ins);
  }

  return {
    totalRecorded: trades.length,
    takenTrades: taken.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    breakevenTrades: breakevens.length,
    winRatePct,
    profitFactor,
    expectancyR,
    avgWinR,
    avgLossR,
    netPnlUsd,
    netR,
    maxDrawdownUsd,
    maxDrawdownR,
    equityCurve,
    monthlyPerformance: Array.from(monthlyMap.entries()).map(([month, v]) => ({
      month,
      ...v,
    })),
    bySetup: Array.from(setupMap.entries())
      .map(([setupType, v]) => ({
        setupType,
        count: v.count,
        wins: v.wins,
        winRatePct: Number(((v.wins / v.count) * 100).toFixed(1)),
        netR: v.netR,
        netUsd: v.netUsd,
      }))
      .sort((a, b) => b.netR - a.netR),
    byInstrument: Array.from(instMap.entries())
      .map(([instrument, v]) => ({
        instrument,
        count: v.count,
        wins: v.wins,
        winRatePct: Number(((v.wins / v.count) * 100).toFixed(1)),
        netR: v.netR,
        netUsd: v.netUsd,
      }))
      .sort((a, b) => b.netR - a.netR),
  };
}
