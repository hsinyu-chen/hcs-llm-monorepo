import {
    LLMProvider,
    LLMProviderCapabilities,
    LLMProviderConfig,
    LLMContent,
    LLMGenerateConfig,
    LLMStreamChunk,
    LLMModelDefinition,
    LLMPart,
    LLMPricingRates,
    LLMProbeResult,
    LLMUsageMetadata,
    pairToolCallIds,
    parseToolArguments,
    readSseJson,
    reportedError,
    toolCallCapabilities,
    toolResultPayload,
    withoutThoughtSignatures
} from '@hcs/llm-core';
import { strictSchema, withoutAbsentKeys } from './optional-keys.js';
import {
    apiError,
    authHeaders,
    blankToUndefined,
    estimateTokens,
    normalizeBaseUrl,
    OPENAI_BASE_URL,
    probeModels,
    profileRates
} from './shared.js';

const PROVIDER_NAME = 'openai-responses';

/** Marks a reasoning item's `encrypted_content` as this provider's in `LLMPart.thoughtSignature`. */
const SIGNATURE_PREFIX = `${PROVIDER_NAME}:`;

/** Every `reasoning.effort` value, lowest first. */
export const OPENAI_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type OpenAIReasoningEffort = typeof OPENAI_REASONING_EFFORTS[number];

const EFFORTS_FROM_LOW: readonly OpenAIReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORTS_WITH_NONE: readonly OpenAIReasoningEffort[] = ['none', ...EFFORTS_FROM_LOW];

/** A request whose prompt exceeds this many tokens is billed at the long-context rates as a whole. */
const LONG_CONTEXT_TOKENS = 272_000;

type ListPrice = Required<Omit<LLMPricingRates, 'cacheStorage'>>;

export interface OpenAIResponsesModelPreset {
    id: string;
    name: string;
    contextSize: number;
    allowedThinkingLevels: readonly OpenAIReasoningEffort[];
    /** api.openai.com rates per 1M tokens. */
    listPrice: ListPrice;
    /** api.openai.com rates per 1M tokens once the prompt exceeds 272K tokens. */
    longContextPrice: ListPrice;
}

const GPT_6_2_SOL_ID = 'gpt-6.2-sol';

export const DEFAULT_OPENAI_RESPONSES_MODEL_ID = GPT_6_2_SOL_ID;

export const OPENAI_RESPONSES_MODEL_PRESETS: readonly OpenAIResponsesModelPreset[] = [
    {
        id: GPT_6_2_SOL_ID, name: 'GPT-6.2 Sol', contextSize: 1_050_000, allowedThinkingLevels: EFFORTS_FROM_LOW,
        listPrice: { input: 2.00, cached: 0.10, output: 10.00 }, longContextPrice: { input: 4.00, cached: 0.20, output: 15.00 }
    },
    {
        id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', contextSize: 1_050_000, allowedThinkingLevels: EFFORTS_FROM_LOW,
        listPrice: { input: 8.00, cached: 0.40, output: 40.00 }, longContextPrice: { input: 16.00, cached: 0.80, output: 60.00 }
    },
    {
        id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', contextSize: 1_050_000, allowedThinkingLevels: EFFORTS_WITH_NONE,
        listPrice: { input: 1.00, cached: 0.05, output: 5.00 }, longContextPrice: { input: 2.00, cached: 0.10, output: 7.50 }
    },
    {
        id: 'gpt-6-luna', name: 'GPT-6 Luna', contextSize: 1_050_000, allowedThinkingLevels: EFFORTS_WITH_NONE,
        listPrice: { input: 0.10, cached: 0.01, output: 0.50 }, longContextPrice: { input: 0.20, cached: 0.02, output: 0.75 }
    }
];

export interface OpenAIResponsesReasoning {
    /** `reasoning.effort`; undefined leaves the API default. */
    effort?: OpenAIReasoningEffort;
    /** Whether `reasoning.summary: 'auto'` is sent. */
    summary: boolean;
    /** Whether the profile's temperature and top P are sent. */
    sampling: boolean;
}

function resolveModelId(config: LLMProviderConfig): string {
    return blankToUndefined(config.modelId) || DEFAULT_OPENAI_RESPONSES_MODEL_ID;
}

function effortRank(effort: string): number {
    return (OPENAI_REASONING_EFFORTS as readonly string[]).indexOf(effort);
}

function parseEffort(value: unknown): OpenAIReasoningEffort | undefined {
    return typeof value === 'string' ? OPENAI_REASONING_EFFORTS[effortRank(value.toLowerCase())] : undefined;
}

/** The allowed effort closest to `requested`; at equal distance the lower effort wins. */
function nearestAllowedEffort(requested: OpenAIReasoningEffort, allowed: readonly OpenAIReasoningEffort[]): OpenAIReasoningEffort {
    const target = effortRank(requested);
    let best = allowed[0];
    for (const effort of allowed) {
        const distance = Math.abs(effortRank(effort) - target);
        const bestDistance = Math.abs(effortRank(best) - target);
        if (distance < bestDistance || (distance === bestDistance && effortRank(effort) < effortRank(best))) best = effort;
    }
    return best;
}

/**
 * What the profile sends for reasoning: a listed model gets the allowed effort nearest the stored
 * `thinkingLevel`, an unlisted id the stored effort as is, and an unset level leaves the API default.
 * Sampling is sent only where reasoning is off or the unlisted id may not reason at all.
 */
export function resolveOpenAIResponsesReasoning(config: LLMProviderConfig): OpenAIResponsesReasoning {
    const preset = OPENAI_RESPONSES_MODEL_PRESETS.find(p => p.id === resolveModelId(config));
    const requested = parseEffort(config.additionalSettings?.['thinkingLevel']);
    const effort = preset && requested ? nearestAllowedEffort(requested, preset.allowedThinkingLevels) : requested;
    return {
        effort,
        summary: (preset !== undefined || effort !== undefined) && effort !== 'none',
        sampling: effort === 'none' || (preset === undefined && effort === undefined)
    };
}

function inputMessage(role: 'user' | 'developer', text: string) {
    return { role, content: [{ type: 'input_text', text }] };
}

function ownEncryptedContent(signature: string | undefined): string | undefined {
    return signature?.startsWith(SIGNATURE_PREFIX) ? signature.slice(SIGNATURE_PREFIX.length) : undefined;
}

interface ResponsesUsage {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
}

/** The events of a Responses stream that the provider reads, with the fields it reads of them. */
type ResponsesEvent =
    | { type: 'response.output_text.delta' | 'response.reasoning_summary_text.delta' | 'response.refusal.delta'; delta: string }
    | { type: 'response.function_call_arguments.delta'; output_index: number; delta: string }
    | {
        type: 'response.output_item.added' | 'response.output_item.done';
        output_index: number;
        item?:
            | { type: 'function_call'; call_id: string; name: string; arguments?: string }
            | { type: 'reasoning'; encrypted_content?: string | null };
    }
    | {
        type: 'response.completed' | 'response.incomplete' | 'response.failed';
        response?: {
            usage?: ResponsesUsage | null;
            incomplete_details?: { reason?: string } | null;
            error?: { code?: string; message?: string } | null;
        };
    }
    | { type: 'error'; code?: string | null; message?: string };

function usageOf(usage: ResponsesUsage | null | undefined): LLMUsageMetadata {
    return {
        prompt: usage?.input_tokens || 0,
        candidates: usage?.output_tokens || 0,
        cached: usage?.input_tokens_details?.cached_tokens || 0
    };
}

export class OpenAIResponsesProvider implements LLMProvider {
    readonly providerName = PROVIDER_NAME;
    settingsComponentId = 'openai-responses-settings';

    private extractConfig(config: LLMProviderConfig) {
        return {
            baseUrl: normalizeBaseUrl(config.baseUrl) || OPENAI_BASE_URL,
            apiKey: (config.apiKey ?? '').trim(),
            modelId: resolveModelId(config),
            temperature: blankToUndefined(config.temperature),
            topP: blankToUndefined(config.additionalSettings?.['topP']),
            maxOutputTokens: blankToUndefined(config.maxOutputTokens)
        };
    }

    isConfigured(config: LLMProviderConfig): boolean {
        return !!(config.apiKey && config.apiKey.trim());
    }

    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities {
        return {
            supportsContextCaching: false,
            supportsThinking: true,
            supportsStructuredOutput: true,
            isLocalProvider: false,
            supportsSpeedMetrics: false,
            ...toolCallCapabilities(config, true)
        };
    }

    getAvailableModels(config: LLMProviderConfig): LLMModelDefinition[] {
        const models: LLMModelDefinition[] = OPENAI_RESPONSES_MODEL_PRESETS.map(p => ({
            id: p.id,
            name: p.name,
            contextSize: p.contextSize,
            supportsThinking: true,
            allowedThinkingLevels: [...p.allowedThinkingLevels],
            getRates: (prompt = 0) => ({ ...(prompt > LONG_CONTEXT_TOKENS ? p.longContextPrice : p.listPrice) })
        }));

        const modelId = resolveModelId(config);
        if (!models.some(m => m.id === modelId)) {
            models.push({ id: modelId, name: `Custom: ${modelId}`, getRates: () => profileRates(config) });
        }
        return models;
    }

    getDefaultModelId(): string {
        return DEFAULT_OPENAI_RESPONSES_MODEL_ID;
    }

    async probe(config: LLMProviderConfig, opts: { signal?: AbortSignal } = {}): Promise<LLMProbeResult> {
        const c = this.extractConfig(config);
        return probeModels(c.baseUrl, c.apiKey, opts.signal);
    }

    async countTokens(_config: LLMProviderConfig, _modelId: string, contents: LLMContent[]): Promise<number> {
        return estimateTokens(contents);
    }

    getPreview(contents: LLMContent[]): LLMContent[] {
        return withoutThoughtSignatures(contents);
    }

    private toInput(systemInstruction: string, contents: LLMContent[]): unknown[] {
        const input: unknown[] = [];
        if (systemInstruction) input.push(inputMessage('developer', systemInstruction));

        for (const con of pairToolCallIds(contents)) {
            if (con.role === 'model') {
                this.pushModelItems(input, con.parts);
                continue;
            }
            const texts: string[] = [];
            for (const p of con.parts) {
                if (p.functionResponse) {
                    const { callId, output } = toolResultPayload(p.functionResponse);
                    input.push({ type: 'function_call_output', call_id: callId, output });
                } else if (p.text) {
                    texts.push(p.text);
                }
            }
            if (texts.length > 0) input.push(inputMessage(con.role === 'system' ? 'developer' : 'user', texts.join('\n')));
        }
        return input;
    }

    /** A part carrying this provider's signature gets its reasoning item right before the item the part becomes. */
    private pushModelItems(input: unknown[], parts: LLMPart[]): void {
        let texts: string[] = [];
        const flushText = () => {
            if (texts.length === 0) return;
            input.push({ role: 'assistant', content: [{ type: 'output_text', text: texts.join('\n') }] });
            texts = [];
        };

        for (const p of parts) {
            const encrypted = ownEncryptedContent(p.thoughtSignature);
            if (encrypted !== undefined) {
                flushText();
                input.push({ type: 'reasoning', summary: [], encrypted_content: encrypted });
            }
            if (p.thought) continue;
            if (p.functionCall) {
                flushText();
                input.push({
                    type: 'function_call',
                    call_id: p.functionCall.id,
                    name: p.functionCall.name,
                    arguments: JSON.stringify(p.functionCall.args ?? {})
                });
            } else if (p.text) {
                texts.push(p.text);
            }
        }
        flushText();
    }

    private buildRequestBody(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMGenerateConfig
    ): Record<string, unknown> {
        const c = this.extractConfig(providerConfig);
        const reasoning = resolveOpenAIResponsesReasoning(providerConfig);
        const temperature = config.temperature ?? c.temperature;
        const maxOutputTokens = config.maxOutputTokens || c.maxOutputTokens;

        const tools = config.tools && config.tools.length > 0
            ? config.tools.map(t => ({
                type: 'function',
                name: t.name,
                description: t.description,
                parameters: t.parameters,
                strict: false
            }))
            : undefined;

        return {
            model: c.modelId,
            store: false,
            stream: true,
            stream_options: { include_obfuscation: false },
            input: this.toInput(systemInstruction, contents),
            ...(reasoning.effort || reasoning.summary ? {
                reasoning: {
                    ...(reasoning.effort ? { effort: reasoning.effort } : {}),
                    ...(reasoning.summary ? { summary: 'auto' } : {})
                }
            } : {}),
            ...(reasoning.sampling && temperature != null ? { temperature } : {}),
            ...(reasoning.sampling && c.topP != null ? { top_p: c.topP } : {}),
            ...(maxOutputTokens != null ? { max_output_tokens: maxOutputTokens } : {}),
            ...(tools ? { tools } : {}),
            ...(config.toolConfig ? { tool_choice: config.toolConfig } : {}),
            ...(config.responseSchema && !tools ? {
                text: {
                    format: {
                        type: 'json_schema',
                        name: 'structured_output',
                        strict: true,
                        schema: strictSchema(config.responseSchema)
                    }
                }
            } : {})
        };
    }

    generateContentStream(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        return withoutAbsentKeys(this.streamChunks(providerConfig, contents, systemInstruction, config), config.tools?.length ? undefined : config.responseSchema);
    }

    private async *streamChunks(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        const c = this.extractConfig(providerConfig);
        const response = await fetch(`${c.baseUrl}/responses`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders(c.apiKey) },
            body: JSON.stringify(this.buildRequestBody(providerConfig, contents, systemInstruction, config)),
            signal: config.signal
        });

        if (!response.ok) throw await apiError(response, c.apiKey);
        if (!response.body) throw new Error('No response body from server.');

        // A reasoning item's signature rides on the next text or function call chunk, so it is sent back right before that item.
        let signature: string | undefined;
        const signed = (chunk: LLMStreamChunk): LLMStreamChunk => {
            if (signature === undefined) return chunk;
            const thoughtSignature = signature;
            signature = undefined;
            return { ...chunk, thoughtSignature };
        };
        const signatureOnly = (): LLMStreamChunk => signed({ thought: true, text: '' });

        // Keyed by `output_index`, which counts reasoning and message items too and so is not the call's own position.
        const streamedCalls = new Map<number, { index: number; name: string }>();

        let refusal = '';
        let finish: LLMStreamChunk | undefined;

        for await (const event of readSseJson<ResponsesEvent>(response.body)) {
            config.signal?.throwIfAborted();

            switch (event.type) {
                case 'response.output_text.delta':
                    yield signed({ text: event.delta });
                    break;
                case 'response.reasoning_summary_text.delta':
                    yield { text: event.delta, thought: true };
                    break;
                case 'response.refusal.delta':
                    refusal += event.delta;
                    break;
                case 'response.output_item.added': {
                    const item = event.item;
                    if (item?.type === 'function_call') {
                        const call = { index: streamedCalls.size, name: item.name };
                        streamedCalls.set(event.output_index, call);
                        yield { functionCallDelta: { ...call, argumentsDelta: item.arguments ?? '' } };
                    }
                    break;
                }
                case 'response.function_call_arguments.delta': {
                    const call = streamedCalls.get(event.output_index);
                    if (call) yield { functionCallDelta: { ...call, argumentsDelta: event.delta } };
                    break;
                }
                case 'response.output_item.done': {
                    const item = event.item;
                    if (item?.type === 'reasoning' && item.encrypted_content) {
                        if (signature !== undefined) yield signatureOnly();
                        signature = SIGNATURE_PREFIX + item.encrypted_content;
                    } else if (item?.type === 'function_call') {
                        yield signed({ functionCall: { id: item.call_id, name: item.name, args: parseToolArguments(item.arguments ?? '') } });
                    }
                    break;
                }
                case 'response.completed':
                    finish = { usageMetadata: usageOf(event.response?.usage), finishReason: 'stop' };
                    break;
                case 'response.incomplete':
                    finish = {
                        usageMetadata: usageOf(event.response?.usage),
                        finishReason: event.response?.incomplete_details?.reason ?? 'incomplete'
                    };
                    break;
                case 'response.failed': {
                    const error = event.response?.error;
                    throw reportedError(`OpenAI response failed (${error?.code}): ${error?.message}`, error?.code);
                }
                case 'error':
                    throw reportedError(`OpenAI stream error (${event.code}): ${event.message}`, event.code);
            }
        }

        if (refusal) throw new Error(`OpenAI refused the request: ${refusal}`);
        if (signature !== undefined) yield signatureOnly();
        if (finish) yield finish;
    }
}
