import type { LLMPricingRates, LLMProviderConfig } from './llm-provider.js';

/** A cleared form field holds blank text, also where the setting is a number. */
export function blankToUndefined<T>(value: T): T | undefined {
    return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

/** The prices entered on the profile, per 1M tokens. */
export function profileRates(config: LLMProviderConfig): LLMPricingRates {
    return {
        input: blankToUndefined(config.inputPrice) ?? 0,
        cached: blankToUndefined(config.cacheInputPrice) ?? 0,
        output: blankToUndefined(config.outputPrice) ?? 0
    };
}
