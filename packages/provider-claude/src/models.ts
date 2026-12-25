import { blankToUndefined, LLMModelDefinition, LLMPricingRates, LLMProviderConfig, nearestLevel, profileRates } from '@hcs/llm-core';

/** The levels of `thinkingLevel`, lowest first: `none` turns thinking off, the others are `output_config.effort`. */
export const CLAUDE_THINKING_LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeThinkingLevel = typeof CLAUDE_THINKING_LEVELS[number];

const EFFORTS: readonly ClaudeThinkingLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** How long the system prompt stays in the cache after its last use; `additionalSettings.cacheTtl`, the first by default. */
export const CLAUDE_CACHE_TTLS = ['1h', '5m'] as const;
export type ClaudeCacheTtl = typeof CLAUDE_CACHE_TTLS[number];

type ListPrice = Required<Omit<LLMPricingRates, 'cacheStorage'>>;

export interface ClaudeModelPreset {
    id: string;
    name: string;
    contextSize: number;
    allowedThinkingLevels: readonly ClaudeThinkingLevel[];
    /** Rates per 1M tokens. */
    listPrice: ListPrice;
    /** Rates of the whole request once its prompt has more than `over` tokens. */
    longPrompt?: { over: number; price: ListPrice };
    /** The API refuses a large answer schema for this model; the provider then only asks for the format, and the answer can miss it. */
    smallFormatsOnly?: boolean;
}

const SONNET_5_6_ID = 'claude-sonnet-5-6';

export const DEFAULT_CLAUDE_MODEL_ID = SONNET_5_6_ID;

export const CLAUDE_MODEL_PRESETS: readonly ClaudeModelPreset[] = [
    {
        id: SONNET_5_6_ID, name: 'Claude Sonnet 5.6', contextSize: 1_000_000, allowedThinkingLevels: EFFORTS,
        listPrice: { input: 2.00, cached: 0.10, output: 10.00 }
    },
    {
        id: 'claude-opus-5-6', name: 'Claude Opus 5.6', contextSize: 1_000_000, allowedThinkingLevels: EFFORTS,
        listPrice: { input: 4.00, cached: 0.20, output: 20.00 }
    },
    {
        id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', contextSize: 1_000_000, allowedThinkingLevels: CLAUDE_THINKING_LEVELS,
        listPrice: { input: 0.10, cached: 0.01, output: 0.50 },
        longPrompt: { over: 100_000, price: { input: 0.50, cached: 0.05, output: 2.50 } },
        smallFormatsOnly: true
    },
    {
        id: 'claude-fable-5-2', name: 'Claude Fable 5.2', contextSize: 1_000_000, allowedThinkingLevels: EFFORTS,
        listPrice: { input: 8.00, cached: 0.20, output: 40.00 },
        smallFormatsOnly: true
    }
];

/** The most every listed model can write. Thinking counts, and only what is written is billed. */
const LISTED_MAX_TOKENS = 128_000;
/** Accepted by every model since Claude 4.5. */
const UNLISTED_MAX_TOKENS = 64_000;

export function resolveModelId(config: LLMProviderConfig): string {
    return blankToUndefined(config.modelId)?.trim() ?? DEFAULT_CLAUDE_MODEL_ID;
}

/** The listed model that the profile sends; undefined for another id. */
export function findClaudePreset(config: LLMProviderConfig): ClaudeModelPreset | undefined {
    const modelId = resolveModelId(config);
    return CLAUDE_MODEL_PRESETS.find(p => p.id === modelId);
}

/** The `max_tokens` of a request for which none is set; the API has no default of its own. */
export function claudeMaxTokens(config: LLMProviderConfig): number {
    return findClaudePreset(config) ? LISTED_MAX_TOKENS : UNLISTED_MAX_TOKENS;
}

/**
 * The level the profile sends: a listed model gets the allowed one nearest the stored `thinkingLevel`, an unlisted
 * id the stored one as is. Undefined leaves it to the API.
 */
export function resolveClaudeThinkingLevel(config: LLMProviderConfig): ClaudeThinkingLevel | undefined {
    const stored = config.additionalSettings?.['thinkingLevel'];
    const requested = typeof stored === 'string' ? CLAUDE_THINKING_LEVELS.find(level => level === stored.toLowerCase()) : undefined;
    const preset = findClaudePreset(config);
    return requested && preset ? nearestLevel(CLAUDE_THINKING_LEVELS, requested, preset.allowedThinkingLevels) : requested;
}

export function resolveClaudeCacheTtl(config: LLMProviderConfig): ClaudeCacheTtl {
    return CLAUDE_CACHE_TTLS.find(ttl => ttl === config.additionalSettings?.['cacheTtl']) ?? CLAUDE_CACHE_TTLS[0];
}

export function availableModels(config: LLMProviderConfig): LLMModelDefinition[] {
    const models: LLMModelDefinition[] = CLAUDE_MODEL_PRESETS.map(p => ({
        id: p.id,
        name: p.name,
        contextSize: p.contextSize,
        supportsThinking: true,
        allowedThinkingLevels: [...p.allowedThinkingLevels],
        getRates: (prompt = 0) => ({ ...(p.longPrompt && prompt > p.longPrompt.over ? p.longPrompt.price : p.listPrice) })
    }));
    if (!findClaudePreset(config)) {
        const modelId = resolveModelId(config);
        models.push({ id: modelId, name: `Custom: ${modelId}`, getRates: () => profileRates(config) });
    }
    return models;
}
