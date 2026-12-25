import { countableText, LLMContent, LLMHttpError, LLMProbeResult, probeJson, withoutKey } from '@hcs/llm-core';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

/** Empty when no address is given. */
export function normalizeBaseUrl(baseUrl: string | undefined): string {
    return (baseUrl ?? '').trim().replace(/\/+$/, '');
}

/** Local OpenAI-compatible servers need no key; a service that does answers 401. */
export function authHeaders(apiKey: string): Record<string, string> {
    return apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {};
}

/** The error to throw for an error answer. */
export async function apiError(response: Response, apiKey: string): Promise<LLMHttpError> {
    return new LLMHttpError(`OpenAI API error (${response.status}): ${withoutKey(await response.text(), apiKey)}`, response.status);
}

/** Lists `{baseUrl}/models` as given; the caller decides whether to retry with `/v1` appended. */
export async function probeModels(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<LLMProbeResult> {
    const result = await requestModels(baseUrl, apiKey, signal);
    return !result.ok && result.message ? { ...result, message: withoutKey(result.message, apiKey) } : result;
}

async function requestModels(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<LLMProbeResult> {
    const res = await probeJson(`${baseUrl}/models`, { headers: authHeaders(apiKey) }, signal);
    if (!res.ok) return res.failure;

    const data = res.json && typeof res.json === 'object' ? (res.json as { data?: unknown }).data : undefined;
    if (!Array.isArray(data)) return { ok: false, reason: 'not-this-server', message: res.snippet };

    return {
        ok: true,
        models: data
            .filter((m): m is { id: string } => typeof m?.id === 'string')
            .map(m => ({ id: m.id }))
    };
}

const CJK = /[\p{Script=Han}\p{Script=Hangul}\u3000-\u30FF\uFF00-\uFFEF]/gu;

/** Roughly one token for each Chinese, Japanese or Korean character, and one for every four characters of other text. */
export function estimateTokens(contents: LLMContent[]): number {
    const text = countableText(contents);
    const others = text.replace(CJK, '').length;
    return Math.ceil(text.length - others + others / 4);
}
