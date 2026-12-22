import React from 'react';
import { ExternalLink } from 'lucide-react';
import { formatPrice } from '../lib/api';
import { StatusBadge } from './StatusBadge';
import { safeExternalHref, type RiskRewardComputation, type ScenarioBlock } from '../types';

/**
 * Highlights prices (e.g. ~28,175, 25,570-25,680) and dates (Dec 16, Oct high)
 * with subtle monospace emphasis without modifying or dropping any text.
 */
function renderFormattedInline(text: string): React.ReactNode {
  const tokenRegex =
    /(~?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s*[-–]\s*~?\d{1,3}(?:,\d{3})+(?:\.\d+)?)?|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:[-–]\d{1,2})?\b|\b(?:1D|4H|1H|15m|5m|3m|1m)\b)/g;

  const parts = text.split(tokenRegex);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (tokenRegex.test(part)) {
      tokenRegex.lastIndex = 0;
      return (
        <span
          key={idx}
          className="font-mono text-[12px] font-medium text-light-on-surface dark:text-dark-on-surface"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/**
 * Splits a dense paragraph into readable sentences while keeping every single word
 * intact and avoiding splits inside decimals, domains (Capital.com), or abbreviations.
 */
function splitParagraphSentences(text: string): string[] {
  const protectedText = text
    .replace(/\b(Capital|TradingView|e\.g|i\.e|vs|Dr|Mr|No|approx|est)\./gi, '$1__DOT__')
    .replace(/(\d)\.(\d)/g, '$1__DEC__$2')
    .replace(/\.([a-z]{2,4})\b/g, '__DOM__$1');

  const rawSentences = protectedText
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(~-])/)
    .map((s) =>
      s
        .replace(/__DOT__/g, '.')
        .replace(/__DEC__/g, '.')
        .replace(/__DOM__/g, '.')
        .trim()
    )
    .filter(Boolean);

  // Also break very long sentences on major sequential connectors (" — ", "; ")
  // ONLY if the sentence is long (> 220 chars), keeping exact original text intact.
  const expanded: string[] = [];
  for (const s of rawSentences) {
    if (s.length > 220 && s.includes(' — ')) {
      const chunks = s.split(/\s+—\s+/).map((c) => c.trim()).filter(Boolean);
      chunks.forEach((c, i) => expanded.push(i === 0 ? c : `— ${c}`));
    } else if (s.length > 260 && s.includes('; ')) {
      const chunks = s.split(/;\s+/).map((c) => c.trim()).filter(Boolean);
      chunks.forEach((c, i) => expanded.push(i < chunks.length - 1 ? `${c};` : c));
    } else {
      expanded.push(s);
    }
  }
  return expanded;
}

function inferStepLabel(sentence: string, index: number, total: number): string | null {
  if (total <= 1) return null;
  const s = sentence.toLowerCase();
  if (s.startsWith('current ') || s.startsWith('currently ') || s.startsWith('at present')) {
    return 'Current State';
  }
  if (s.startsWith('following ') || s.startsWith('after ') || s.startsWith('then ') || s.startsWith('subsequently')) {
    return 'Price Sequence';
  }
  if (s.startsWith('however') || s.startsWith('conflict') || s.startsWith('leaving a conflict')) {
    return 'Key Conflict';
  }
  if (s.startsWith('therefore') || s.startsWith('consequently') || s.startsWith('as a result') || s.startsWith('overall')) {
    return 'Takeaway';
  }
  if (s.startsWith('—')) {
    return 'Context Note';
  }
  if (index === 0) return 'Macro / Overview';
  return `Point ${index + 1}`;
}

/**
 * Renders long explanatory analysis text in a structured, easy-to-understand layout
 * (labeled lines + bulleted sequences) WITHOUT shortening or dropping a single word.
 */
export function StructuredTextBlock({ text }: { text: string | null | undefined }) {
  if (!text || !text.trim()) {
    return (
      <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
        —
      </span>
    );
  }

  const normalized = text.replace(/\r\n/g, '\n').trim();
  const explicitLines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // If the AI already emitted structured lines or bullets, render them crisply.
  if (explicitLines.length >= 2) {
    return (
      <div className="space-y-1.5 font-body text-body-sm leading-relaxed text-light-on-surface-variant dark:text-dark-on-surface-variant">
        {explicitLines.map((line, i) => {
          const bulletMatch = line.match(/^[-•*]\s+(.*)$/);
          const body = bulletMatch ? bulletMatch[1] : line;
          const labelMatch = body.match(/^([A-Za-z0-9/()&\-\s]{2,36}):\s+(.+)$/);

          if (bulletMatch) {
            return (
              <div key={i} className="flex items-start gap-2 pl-2">
                <span className="mt-2 w-1.5 h-1.5 rounded-full bg-light-outline dark:bg-dark-outline shrink-0" />
                <div className="min-w-0">
                  {labelMatch ? (
                    <>
                      <span className="font-label text-[12px] text-light-on-surface dark:text-dark-on-surface mr-1">
                        {labelMatch[1]}:
                      </span>
                      <span>{renderFormattedInline(labelMatch[2])}</span>
                    </>
                  ) : (
                    renderFormattedInline(body)
                  )}
                </div>
              </div>
            );
          }

          if (labelMatch) {
            return (
              <div
                key={i}
                className="pl-2.5 border-l-2 border-light-outline-variant dark:border-dark-outline-variant"
              >
                <span className="font-label text-[12px] text-light-on-surface dark:text-dark-on-surface mr-1.5">
                  {labelMatch[1]}:
                </span>
                <span>{renderFormattedInline(labelMatch[2])}</span>
              </div>
            );
          }

          return (
            <p key={i} className="leading-relaxed">
              {renderFormattedInline(body)}
            </p>
          );
        })}
      </div>
    );
  }

  // Otherwise break dense single paragraphs into clearly labeled, scannable rows
  // preserving 100% of the exact original wording.
  const sentences = splitParagraphSentences(normalized);
  if (sentences.length <= 1) {
    return (
      <p className="font-body text-body-sm leading-relaxed text-light-on-surface-variant dark:text-dark-on-surface-variant">
        {renderFormattedInline(normalized)}
      </p>
    );
  }

  return (
    <div className="space-y-2 font-body text-body-sm leading-relaxed text-light-on-surface-variant dark:text-dark-on-surface-variant">
      {sentences.map((sent, idx) => {
        const label = inferStepLabel(sent, idx, sentences.length);
        // Also split multi-clause "Following ..., price A, B, and C" smoothly only visually via indentation
        const isFollowupNote = sent.startsWith('— ');
        const cleanSent = isFollowupNote ? sent.slice(2) : sent;
        return (
          <div
            key={idx}
            className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3 pl-2.5 border-l-2 border-light-outline-variant dark:border-dark-outline-variant"
          >
            {label && (
              <span className="font-mono text-[10px] uppercase tracking-wider text-light-on-surface dark:text-dark-on-surface bg-light-surface-container-low dark:bg-dark-surface-container-low px-1.5 py-0.5 rounded shrink-0 sm:w-[116px]">
                {label}
              </span>
            )}
            <div className="min-w-0 flex-1">{renderFormattedInline(cleanSent)}</div>
          </div>
        );
      })}
    </div>
  );
}

export interface StructuredAnalysisProps {
  instrument: string;
  decision: string;
  directionalBias: string;
  setupType?: string | null;
  side?: 'LONG' | 'SHORT' | null;
  entryMin?: number | null;
  entryMax?: number | null;
  stopLoss?: number | null;
  target1?: number | null;
  target2?: number | null;
  target3?: number | null;
  rrComputation?: RiskRewardComputation | null;
  higherTimeframeContext?: string | null;
  marketStructure?: string | null;
  intermediateTimeframeAnalysis?: string | null;
  lowerTimeframeConfirmation?: string | null;
  liquidityObservations?: string[];
  pdArrays?: string[];
  evidenceFor?: string[];
  evidenceAgainst?: string[];
  missingInformation?: string[];
  invalidationConditions?: string[];
  bullishScenario?: ScenarioBlock | null;
  bearishScenario?: ScenarioBlock | null;
  reasoning?: string | null;
  exitGuidance?: string | null;
  retrievalMode?: string | null;
  retrievedSources?: Array<{
    chunk_id: string;
    source_title: string;
    lesson_title: string;
    creator: string;
    lesson_url: string | null;
    knowledge_label: string;
  }>;
}

export function StructuredAnalysisView(props: StructuredAnalysisProps) {
  const {
    instrument,
    decision,
    directionalBias,
    setupType,
    side,
    entryMin,
    entryMax,
    stopLoss,
    target1,
    target2,
    target3,
    rrComputation,
    higherTimeframeContext,
    marketStructure,
    intermediateTimeframeAnalysis,
    lowerTimeframeConfirmation,
    liquidityObservations = [],
    pdArrays = [],
    evidenceFor = [],
    evidenceAgainst = [],
    missingInformation = [],
    invalidationConditions = [],
    bullishScenario,
    bearishScenario,
    reasoning,
    exitGuidance,
    retrievalMode,
    retrievedSources = [],
  } = props;

  const entryZoneStr =
    entryMin !== null && entryMin !== undefined
      ? entryMax !== null && entryMax !== undefined && entryMax !== entryMin
        ? `${formatPrice(entryMin)} – ${formatPrice(entryMax)}`
        : formatPrice(entryMin)
      : '—';

  const targetsSummary = [target1, target2, target3]
    .filter((v): v is number => v !== null && v !== undefined)
    .map((v, i) => `TP${i + 1}: ${formatPrice(v)}`)
    .join(' · ');

  const maxEvidenceRows = Math.max(evidenceFor.length, evidenceAgainst.length);

  const mtfRows = [
    { label: 'Higher Timeframe (1D / HTF)', value: higherTimeframeContext },
    { label: 'Market Structure', value: marketStructure },
    { label: 'Intermediate TF (4H / 1H)', value: intermediateTimeframeAnalysis },
    { label: 'Lower TF Confirmation (15m–1m)', value: lowerTimeframeConfirmation },
  ].filter((row) => Boolean(row.value && row.value.trim()));

  return (
    <div className="flex flex-col gap-gutter-md">
      {/* 1. Executive Conclusion Summary Table */}
      <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
        <div className="px-3 py-2 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm uppercase tracking-wider">
          Conclusion Summary Table
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-body text-body-sm">
            <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
              <tr>
                <th className="px-3 py-2 w-[170px] bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Instrument
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm font-semibold">{instrument}</td>
                <th className="px-3 py-2 w-[160px] bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Decision
                </th>
                <td className="px-3 py-2">
                  <StatusBadge status={decision} />
                </td>
              </tr>
              <tr>
                <th className="px-3 py-2 bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Directional Bias
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm font-semibold">{directionalBias}</td>
                <th className="px-3 py-2 bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Setup / Side
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm">
                  {setupType || 'None'}{side ? ` (${side})` : ''}
                </td>
              </tr>
              <tr>
                <th className="px-3 py-2 bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Entry Zone
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm tabular-nums">{entryZoneStr}</td>
                <th className="px-3 py-2 bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Stop Loss
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm tabular-nums text-light-bearish dark:text-dark-bearish">
                  {formatPrice(stopLoss)}
                </td>
              </tr>
              <tr>
                <th className="px-3 py-2 bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Targets
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm tabular-nums text-light-bullish dark:text-dark-bullish">
                  {targetsSummary || '—'}
                </td>
                <th className="px-3 py-2 bg-light-surface-container-low/50 dark:bg-dark-surface-container-low/50 font-label text-label-sm">
                  Risk / Contract
                </th>
                <td className="px-3 py-2 font-mono text-mono-sm tabular-nums">
                  {rrComputation?.riskUsdPerContract
                    ? `$${rrComputation.riskUsdPerContract.toFixed(2)} (${rrComputation.riskPoints} pts)`
                    : retrievalMode
                      ? `RAG: ${retrievalMode}`
                      : '—'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Deterministic R:R Target Table */}
      {rrComputation && rrComputation.targets.length > 0 && (
        <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
          <div className="px-3 py-2 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm uppercase tracking-wider">
            Deterministic Risk / Reward Table
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse font-mono text-mono-sm tabular-nums">
              <thead className="bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60 font-label text-label-sm">
                <tr>
                  <th className="px-3 py-1.5">Target</th>
                  <th className="px-3 py-1.5 text-right">Price</th>
                  <th className="px-3 py-1.5 text-right">Reward (Pts)</th>
                  <th className="px-3 py-1.5 text-right">Ticks</th>
                  <th className="px-3 py-1.5 text-right">USD / Contract</th>
                  <th className="px-3 py-1.5 text-right">R:R Ratio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {rrComputation.targets.map((t, i) => (
                  <tr key={i}>
                    <td className="px-3 py-1.5 font-body">{t.label}</td>
                    <td className="px-3 py-1.5 text-right text-light-bullish dark:text-dark-bullish">
                      {formatPrice(t.price)}
                    </td>
                    <td className="px-3 py-1.5 text-right">{t.rewardPoints.toFixed(2)}</td>
                    <td className="px-3 py-1.5 text-right">{t.rewardTicks ?? '—'}</td>
                    <td className="px-3 py-1.5 text-right">
                      {t.rewardUsdPerContract !== null ? `$${t.rewardUsdPerContract.toFixed(2)}` : '—'}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {t.rrRatio !== null ? `${t.rrRatio.toFixed(2)}R` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rrComputation.validationErrors.length > 0 && (
            <div className="px-3 py-2 border-t border-light-outline-variant dark:border-dark-outline-variant text-light-warning dark:text-dark-warning font-body text-[12px]">
              Validation: {rrComputation.validationErrors.join(' ')}
            </div>
          )}
        </div>
      )}

      {/* 3. Bullish vs Bearish Scenarios Table */}
      {(bullishScenario || bearishScenario) && (
        <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
          <div className="px-3 py-2 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm uppercase tracking-wider">
            Bullish vs Bearish Scenarios
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse font-body text-body-sm">
              <thead className="bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60 font-label text-label-sm">
                <tr>
                  <th className="px-3 py-1.5 w-[110px]">Scenario</th>
                  <th className="px-3 py-1.5">Condition / Trigger</th>
                  <th className="px-3 py-1.5">Draw / Target</th>
                  <th className="px-3 py-1.5">Invalidation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {bullishScenario && (
                  <tr>
                    <td className="px-3 py-2 font-label text-label-sm text-light-bullish dark:text-dark-bullish align-top">
                      Bullish
                    </td>
                    <td className="px-3 py-2 align-top">{renderFormattedInline(bullishScenario.condition)}</td>
                    <td className="px-3 py-2 align-top">{renderFormattedInline(bullishScenario.target)}</td>
                    <td className="px-3 py-2 align-top">{renderFormattedInline(bullishScenario.invalidation)}</td>
                  </tr>
                )}
                {bearishScenario && (
                  <tr>
                    <td className="px-3 py-2 font-label text-label-sm text-light-bearish dark:text-dark-bearish align-top">
                      Bearish
                    </td>
                    <td className="px-3 py-2 align-top">{renderFormattedInline(bearishScenario.condition)}</td>
                    <td className="px-3 py-2 align-top">{renderFormattedInline(bearishScenario.target)}</td>
                    <td className="px-3 py-2 align-top">{renderFormattedInline(bearishScenario.invalidation)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. Top-Down Multi-Timeframe Breakdown Table (Full Detail, Structured) */}
      {mtfRows.length > 0 && (
        <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
          <div className="px-3 py-2 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm uppercase tracking-wider">
            Top-Down Structured Breakdown (Full Detail)
          </div>
          <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
            {mtfRows.map((row) => (
              <div
                key={row.label}
                className="p-3 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 items-start"
              >
                <div className="md:col-span-3 font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
                  {row.label}
                </div>
                <div className="md:col-span-9 min-w-0">
                  <StructuredTextBlock text={row.value} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. Liquidity Observations & PD Arrays Table */}
      {(liquidityObservations.length > 0 || pdArrays.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
          <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
            <div className="px-3 py-1.5 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm">
              Liquidity Observations ({liquidityObservations.length})
            </div>
            {liquidityObservations.length > 0 ? (
              <table className="w-full text-left border-collapse font-body text-body-sm">
                <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                  {liquidityObservations.map((item, i) => (
                    <tr key={i}>
                      <td className="px-2.5 py-1.5 w-8 font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant align-top">
                        {i + 1}.
                      </td>
                      <td className="px-2.5 py-1.5 align-top">{renderFormattedInline(item)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-3 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                None recorded.
              </div>
            )}
          </div>

          <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
            <div className="px-3 py-1.5 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm">
              PD Arrays ({pdArrays.length})
            </div>
            {pdArrays.length > 0 ? (
              <table className="w-full text-left border-collapse font-body text-body-sm">
                <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                  {pdArrays.map((item, i) => (
                    <tr key={i}>
                      <td className="px-2.5 py-1.5 w-8 font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant align-top">
                        {i + 1}.
                      </td>
                      <td className="px-2.5 py-1.5 align-top">{renderFormattedInline(item)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-3 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                None recorded.
              </div>
            )}
          </div>
        </div>
      )}

      {/* 6. Evidence For vs Evidence Against Comparison Table */}
      {maxEvidenceRows > 0 && (
        <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
          <div className="px-3 py-2 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm uppercase tracking-wider">
            Evidence Comparison Table
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse font-body text-body-sm">
              <thead className="bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60 font-label text-label-sm">
                <tr>
                  <th className="px-3 py-1.5 w-1/2 text-light-bullish dark:text-dark-bullish">
                    Evidence For ({evidenceFor.length})
                  </th>
                  <th className="px-3 py-1.5 w-1/2 text-light-bearish dark:text-dark-bearish">
                    Evidence Against ({evidenceAgainst.length})
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {Array.from({ length: maxEvidenceRows }).map((_, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 align-top">
                      {evidenceFor[idx] ? renderFormattedInline(evidenceFor[idx]) : '—'}
                    </td>
                    <td className="px-3 py-2 align-top">
                      {evidenceAgainst[idx] ? renderFormattedInline(evidenceAgainst[idx]) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 7. Reasoning, Invalidation & Exit Guidance (Structured Full Text) */}
      {(reasoning || exitGuidance || invalidationConditions.length > 0) && (
        <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
          <div className="px-3 py-2 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm uppercase tracking-wider">
            Detailed Reasoning &amp; Management
          </div>
          <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
            {reasoning && (
              <div className="p-3 space-y-1.5">
                <div className="font-label text-label-sm">Reasoning</div>
                <StructuredTextBlock text={reasoning} />
              </div>
            )}
            {invalidationConditions.length > 0 && (
              <div className="p-3 space-y-1">
                <div className="font-label text-label-sm text-light-bearish dark:text-dark-bearish">
                  Invalidation Conditions
                </div>
                <ul className="space-y-1 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  {invalidationConditions.map((cond, i) => (
                    <li key={i} className="flex items-start gap-2 pl-1">
                      <span className="mt-2 w-1.5 h-1.5 rounded-full bg-light-bearish dark:bg-dark-bearish shrink-0" />
                      <span>{renderFormattedInline(cond)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {exitGuidance && (
              <div className="p-3 space-y-1.5">
                <div className="font-label text-label-sm">Exit Guidance</div>
                <StructuredTextBlock text={exitGuidance} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* 8. Missing Information */}
      {missingInformation.length > 0 && (
        <div className="rounded border border-light-warning dark:border-dark-warning bg-light-warning-container/30 dark:bg-dark-warning-container/30 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-light-warning/40 dark:border-dark-warning/40 font-label text-label-sm">
            Missing Information ({missingInformation.length})
          </div>
          <ul className="p-3 space-y-1 font-body text-body-sm">
            {missingInformation.map((m, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="font-mono text-[11px] shrink-0">{i + 1}.</span>
                <span>{renderFormattedInline(m)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 9. Approved Sources Consulted Table */}
      {retrievedSources.length > 0 && (
        <div className="rounded border border-light-outline-variant dark:border-dark-outline-variant overflow-hidden">
          <div className="px-3 py-1.5 bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm">
            Approved ICT Sources Consulted ({retrievedSources.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse font-body text-body-sm">
              <thead className="bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60 font-label text-label-sm">
                <tr>
                  <th className="px-3 py-1.5">Source</th>
                  <th className="px-3 py-1.5">Lesson</th>
                  <th className="px-3 py-1.5">Label</th>
                  <th className="px-3 py-1.5 w-10">Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {retrievedSources.map((s) => {
                  const href = safeExternalHref(s.lesson_url);
                  return (
                    <tr key={s.chunk_id}>
                      <td className="px-3 py-1.5">{s.source_title}</td>
                      <td className="px-3 py-1.5">{s.lesson_title}</td>
                      <td className="px-3 py-1.5 font-mono text-[11px]">{s.knowledge_label}</td>
                      <td className="px-3 py-1.5">
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer" aria-label="Open source link">
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
