/**
 * AI model list prices and per-call cost computation.
 *
 * Gemini Helium pricing (paid tier, per 1M tokens, USD):
 * - input: $1.50
 * - cached input (implicit caching): $0.075
 * - output (including thinking tokens): $7.50
 *
 * Thinking tokens are billed at the output rate; cached tokens are a subset of
 * input tokens and are billed at the cached rate instead of the input rate.
 */
export interface AiTokenUsage {
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
}

export interface AiModelPrice {
  inputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export const DEFAULT_AI_MODEL = 'gemini-helium';

export const AI_MODEL_PRICES: Record<string, AiModelPrice> = {
  'gemini-helium': {
    inputPerMillionUsd: 1.5,
    cachedInputPerMillionUsd: 0.075,
    outputPerMillionUsd: 7.5,
  },
};

function tokenCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function computeAiCostUsd(
  model: string,
  usage: AiTokenUsage,
): { inputTokens: number; cachedTokens: number; outputTokens: number; thoughtTokens: number; costUsd: number } {
  const inputTokens = tokenCount(usage.inputTokens);
  const cachedTokens = Math.min(tokenCount(usage.cachedTokens), inputTokens);
  const outputTokens = tokenCount(usage.outputTokens);
  const thoughtTokens = tokenCount(usage.thoughtTokens);
  const price = AI_MODEL_PRICES[model] ?? AI_MODEL_PRICES[DEFAULT_AI_MODEL];
  const billableInput = inputTokens - cachedTokens;
  const billedOutput = outputTokens + thoughtTokens;
  const raw =
    (billableInput * price.inputPerMillionUsd +
      cachedTokens * price.cachedInputPerMillionUsd +
      billedOutput * price.outputPerMillionUsd) /
    1_000_000;
  return {
    inputTokens,
    cachedTokens,
    outputTokens,
    thoughtTokens,
    costUsd: Math.round(raw * 1_000_000) / 1_000_000,
  };
}
