import { LLMProbeResult, probeJson, withoutKey } from '@hcs/llm-core';
import { isSupportedModel } from './models.js';

const API_VERSION = '2026-10-21';

/** Lists the models of the account that this provider supports. */
export async function probeModels(baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<LLMProbeResult> {
    const res = await probeJson(`${baseUrl}/v1/models?limit=1000`, {
        headers: { Authorization: `Bearer ${apiKey}`, 'anthropic-version': API_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' }
    }, signal);
    if (!res.ok) {
        const { failure } = res;
        return failure.message ? { ...failure, message: withoutKey(failure.message, apiKey) } : failure;
    }

    const listed = (res.json as { data?: { id?: string; max_input_tokens?: number | null }[] } | null)?.data;
    if (!Array.isArray(listed)) return { ok: false, reason: 'not-this-server', message: res.snippet };
    return {
        ok: true,
        models: listed.flatMap(({ id, max_input_tokens: contextSize }) =>
            typeof id === 'string' && isSupportedModel(id) ? [{ id, ...(typeof contextSize === 'number' ? { contextSize } : {}) }] : [])
    };
}
