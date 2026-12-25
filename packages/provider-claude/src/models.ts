import { blankToUndefined, LLMModelDefinition, LLMPricingRates, LLMProviderConfig, profileRates } from '@hcs/llm-core';

/** The values of `additionalSettings.thinkingLevel`, lowest first: how much the model thinks and writes. */
export const CLAUDE_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeThinkingLevel = typeof CLAUDE_THINKING_LEVELS[number];

export interface ClaudeModelPreset {
    id: string;
    name: string;
    contextSize: number;
    /** Rates per 1M tokens. */
    listPrice: Required<Omit<LLMPricingRates, 'cacheStorage'>>;
}

const SONNET_5_6_ID = 'claude-sonnet-5-6';

export const DEFAULT_CLAUDE_MODEL_ID = SONNET_5_6_ID;

export const CLAUDE_MODEL_PRESETS: readonly ClaudeModelPreset[] = [
    { id: SONNET_5_6_ID, name: 'Claude Sonnet 5.6', contextSize: 1_000_000, listPrice: { input: 2.00, cached: 0.10, output: 10.00 } },
    { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', contextSize: 1_000_000, listPrice: { input: 4.00, cached: 0.20, output: 20.00 } }
];

/** The `max_tokens` of a request for which none is set: the API has no default, and only what is written is billed. */
export const CLAUDE_MAX_TOKENS = 128_000;

/** Whether the model is of version 5.6 or later; older ones take other requests. */
export function isSupportedModel(id: string): boolean {
    const [, major, minor = '0'] = /^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id) ?? [];
    return Number(major) > 5 || (Number(major) === 5 && Number(minor) >= 6);
}

export function resolveModelId(config: LLMProviderConfig): string {
    return blankToUndefined(config.modelId)?.trim() ?? DEFAULT_CLAUDE_MODEL_ID;
}

/** The listed model that the profile sends; undefined for another id. */
export function findClaudePreset(config: LLMProviderConfig): ClaudeModelPreset | undefined {
    const modelId = resolveModelId(config);
    return CLAUDE_MODEL_PRESETS.find(p => p.id === modelId);
}

/** The level the profile sends; undefined leaves it to the API. */
export function resolveClaudeThinkingLevel(config: LLMProviderConfig): ClaudeThinkingLevel | undefined {
    return CLAUDE_THINKING_LEVELS.find(level => level === config.additionalSettings?.['thinkingLevel']);
}

export function availableModels(config: LLMProviderConfig): LLMModelDefinition[] {
    const models: LLMModelDefinition[] = CLAUDE_MODEL_PRESETS.map(p => ({
        id: p.id,
        name: p.name,
        contextSize: p.contextSize,
        supportsThinking: true,
        allowedThinkingLevels: [...CLAUDE_THINKING_LEVELS],
        getRates: () => ({ ...p.listPrice })
    }));
    if (!findClaudePreset(config)) {
        const modelId = resolveModelId(config);
        models.push({ id: modelId, name: `Custom: ${modelId}`, getRates: () => profileRates(config) });
    }
    return models;
}
