import { LLMProbeResult, probeJson, withoutKey } from '@hcs/llm-core';

const API_VERSION = '2026-10-21';

interface ErrorBody {
    error?: { message?: string } | null;
}

/** A 401 about the account's own settings: no other key of the account would do. The API gives it no code of its own. */
export function forbidsBrowsers(body: unknown): boolean {
    return !!(body as ErrorBody | null | undefined)?.error?.message?.startsWith('CORS requests are not allowed');
}

/** Lists the models of the account: `knownIds` first and in their order, then the others as the API lists them. */
export async function probeModels(baseUrl: string, apiKey: string, knownIds: string[], signal?: AbortSignal): Promise<LLMProbeResult> {
    const res = await probeJson(`${baseUrl}/v1/models?limit=1000`, {
        headers: { Authorization: `Bearer ${apiKey}`, 'anthropic-version': API_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' }
    }, signal);
    if (!res.ok) {
        const { failure } = res;
        return {
            ...failure,
            ...(forbidsBrowsers(res.json) ? { reason: 'http' } : {}),
            ...(failure.message ? { message: withoutKey(failure.message, apiKey) } : {})
        };
    }

    const listed = (res.json as { data?: { id?: string; max_input_tokens?: number | null }[] } | null)?.data;
    if (!Array.isArray(listed)) return { ok: false, reason: 'not-this-server', message: res.snippet };

    const models = listed.flatMap(({ id, max_input_tokens: contextSize }) =>
        typeof id === 'string' ? [{ id, ...(typeof contextSize === 'number' ? { contextSize } : {}) }] : []);
    const known = knownIds.flatMap(id => models.filter(model => model.id === id));
    return { ok: true, models: [...known, ...models.filter(model => !known.includes(model))] };
}
