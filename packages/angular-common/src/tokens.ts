import { InjectionToken, Signal, signal } from '@angular/core';
import { LLMConfig, ILLMStorage } from '@hcs/llm-core';
import { LLMTranslations } from './translations.js';

/**
 * Injection Token for LLM Config Data in Portal components.
 */
export const LLM_CONFIG_DATA = new InjectionToken<LLMConfig>('HCS_LLM_CONFIG_DATA');

/**
 * Injection Token for the Storage Service.
 */
export const LLM_STORAGE_TOKEN = new InjectionToken<ILLMStorage>('HCS_LLM_STORAGE_TOKEN');

/**
 * Asks the user to confirm an action; resolves `true` to proceed.
 * Defaults to `window.confirm`; hosts with their own dialogs provide a replacement.
 */
export const LLM_CONFIRM = new InjectionToken<(message: string) => Promise<boolean>>('HCS_LLM_CONFIRM', {
    providedIn: 'root',
    factory: () => (message: string) => Promise.resolve(window.confirm(message))
});

/**
 * Whether the host shows pricing. The settings component provides its `showPricing` input to the provider's form.
 */
export const LLM_SHOW_PRICING = new InjectionToken<Signal<boolean>>('HCS_LLM_SHOW_PRICING', {
    providedIn: 'root',
    factory: () => signal(true).asReadonly()
});

/**
 * Injection Token for providing translations to the LLM UI.
 */
export const LLM_TRANSLATIONS = new InjectionToken<LLMTranslations>('HCS_LLM_TRANSLATIONS');
