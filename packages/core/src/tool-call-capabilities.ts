import type { LLMProviderCapabilities, LLMProviderConfig } from './llm-provider.js';

/**
 * The tool call part of a provider's `getCapabilities`: what the profile sets in `additionalSettings`, else `byDefault`.
 * Parallel calls the profile does not set are off with native ones, and for a provider that is off by default.
 */
export function toolCallCapabilities(
    config: LLMProviderConfig | undefined,
    byDefault: boolean
): Required<Pick<LLMProviderCapabilities, 'supportsNativeToolCalls' | 'supportsParallelToolCalls'>> {
    const setting = (key: string): boolean | undefined => {
        const value = config?.additionalSettings?.[key];
        return typeof value === 'boolean' ? value : undefined;
    };
    const supportsNativeToolCalls = setting('supportsNativeToolCalls') ?? byDefault;
    return {
        supportsNativeToolCalls,
        supportsParallelToolCalls: setting('supportsParallelToolCalls') ?? (supportsNativeToolCalls && byDefault)
    };
}
