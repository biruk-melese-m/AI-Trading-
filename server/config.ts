import dotenv from 'dotenv';

dotenv.config();

export interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export const AI_CONFIG = {
  provider: 'google-gemini' as const,
  analysisModel: process.env.GEMINI_ANALYSIS_MODEL?.trim() || 'gemini-helium',
  learningModel: process.env.GEMINI_LEARNING_MODEL?.trim() || 'gemini-helium',
  embeddingModel: process.env.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-2',
  embeddingDimensions: 1536,
  promptVersion: 'ict-topdown-v1.0',
  learningPromptVersion: 'ict-rag-learn-v1.0',
  ruleVersion: 'ict-rules-v1.0',
  requestTimeoutMs: 60000,
};

// Configurable estimated pricing (USD per 1M tokens).
// Estimates only — not exact billed amounts.
export const DEFAULT_MODEL_PRICING: Record<string, ModelPricing> = {
  'gemini-helium': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  'gemini-4-neon': { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0 },
  'gemini-4-hydrogen': { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  'gemini-3.5-flash-lite': { inputPerMillionUsd: 0.075, outputPerMillionUsd: 0.3 },
  'gemini-embedding-2': { inputPerMillionUsd: 0.025, outputPerMillionUsd: 0 },
};

export function estimateCostUsd(
  modelId: string,
  tokensIn: number,
  tokensOut: number,
  customPricing?: Record<string, ModelPricing>
): number {
  const pricing =
    customPricing?.[modelId] ??
    DEFAULT_MODEL_PRICING[modelId] ??
    DEFAULT_MODEL_PRICING['gemini-helium'];
  const cost =
    (Math.max(0, tokensIn) / 1_000_000) * pricing.inputPerMillionUsd +
    (Math.max(0, tokensOut) / 1_000_000) * pricing.outputPerMillionUsd;
  return Number(cost.toFixed(6));
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
}
