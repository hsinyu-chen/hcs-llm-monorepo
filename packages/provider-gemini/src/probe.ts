import { LLMProbeResult, probeJson } from '@hcs/llm-core';
import { API_VERSION } from './api-version.js';

// 1000 is the largest page, far above the number of models.
const MODELS_URL = `https://generativelanguage.googleapis.com/${API_VERSION}/models?pageSize=1000`;

interface ListedModel {
    name: string;
    inputTokenLimit?: unknown;
}

/** Google answers 400 to a wrong key, unless the key has the format of its newer ones: those get 401. */
function refusesKey(body: unknown): boolean {
    const details = (body as { error?: { details?: unknown } } | null | undefined)?.error?.details;
    return Array.isArray(details) && details.some(detail => detail?.reason === 'API_KEY_INVALID');
}

function generatesContent(model: any): model is ListedModel {
    return typeof model?.name === 'string'
        && Array.isArray(model.supportedGenerationMethods)
        && model.supportedGenerationMethods.includes('generateContent');
}

/** Lists the models that generate content: `knownIds` first and in their order, then the others as the API lists them. */
export async function probeModels(apiKey: string | undefined, knownIds: string[], signal?: AbortSignal): Promise<LLMProbeResult> {
    const res = await probeJson(MODELS_URL, { headers: apiKey?.trim() ? { 'x-goog-api-key': apiKey } : {} }, signal);
    if (!res.ok) return refusesKey(res.json) ? { ...res.failure, reason: 'unauthorized' } : res.failure;

    const listed = (res.json as { models?: unknown } | null)?.models;
    if (!Array.isArray(listed)) return { ok: false, reason: 'not-this-server', message: res.snippet };

    const models = listed.filter(generatesContent).map(({ name, inputTokenLimit }) => ({
        id: name.replace(/^models\//, ''),
        ...(typeof inputTokenLimit === 'number' ? { contextSize: inputTokenLimit } : {})
    }));
    const known = knownIds.flatMap(id => models.filter(model => model.id === id));
    return { ok: true, models: [...known, ...models.filter(model => !known.includes(model))] };
}
