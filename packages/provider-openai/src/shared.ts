import { LLMContent, LLMPricingRates, LLMProbeResult, LLMProviderConfig, probeJson } from '@hcs/llm-core';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export function blankToUndefined<T>(value: T): T | undefined {
    return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

export function normalizeBaseUrl(baseUrl: string | undefined): string {
    return (baseUrl ?? '').trim().replace(/\/+$/, '') || OPENAI_BASE_URL;
}

/** Local OpenAI-compatible servers need no key; a service that does answers 401. */
export function authHeaders(apiKey: string): Record<string, string> {
    return apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {};
}

/** The prices entered on the profile, per 1M tokens. */
export function profileRates(config: LLMProviderConfig): LLMPricingRates {
    return {
        input: blankToUndefined(config.inputPrice) ?? 0,
        cached: blankToUndefined(config.cacheInputPrice) ?? 0,
        output: blankToUndefined(config.outputPrice) ?? 0
    };
}

/** Lists `{baseUrl}/models` as given; the caller decides whether to retry with `/v1` appended. */
export async function probeModels(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<LLMProbeResult> {
    const res = await probeJson(`${baseUrl}/models`, { headers: authHeaders(apiKey) }, signal);
    if (!res.ok) return res;

    const data = res.json && typeof res.json === 'object' ? (res.json as { data?: unknown }).data : undefined;
    if (!Array.isArray(data)) return { ok: false, reason: 'not-this-server', message: res.snippet };

    return {
        ok: true,
        models: data
            .filter((m): m is { id: string } => typeof m?.id === 'string')
            .map(m => ({ id: m.id }))
    };
}

/** Roughly four characters per token. */
export function estimateTokens(contents: LLMContent[]): number {
    const text = contents.flatMap(c => c.parts).map(p => p.text || '').join('\n');
    return Math.ceil(text.length / 4);
}

/** Tool call arguments as an object; text that is not JSON comes back as `{ _raw }`. */
export function parseToolArguments(text: string): Record<string, unknown> {
    if (!text) return {};
    try { return JSON.parse(text); }
    catch { return { _raw: text }; }
}
