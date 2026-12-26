import {
    LLMProvider,
    LLMProviderCapabilities,
    LLMProviderConfig,
    LLMContent,
    LLMFunctionCall,
    LLMGenerateConfig,
    LLMStreamChunk,
    LLMModelDefinition,
    LLMPricingRates,
    LLMProbeResult,
    LLMRefusalError,
    ChatCompletionChunk,
    StreamedToolCall,
    addToolCallPiece,
    blankToUndefined,
    pairToolCallIds,
    parseToolArguments,
    profileRates,
    readSseJson,
    toolCallCapabilities,
    toolResultPayload
} from '@hcs/llm-core';
import { strictSchema, withoutAbsentKeys } from './optional-keys.js';
import {
    apiError,
    authHeaders,
    estimateTokens,
    normalizeBaseUrl,
    OPENAI_BASE_URL,
    probeModels
} from './shared.js';

/** Reasoning effort sent in chat_template_kwargs when the profile sets none. */
export const OPENAI_DEFAULT_REASONING_EFFORT = 'low';

export interface OpenAIChatTemplateKwargs {
    enable_thinking: boolean;
    reasoning_effort: string;
}

/**
 * The `chat_template_kwargs` the profile sends, or undefined when it sends none and leaves thinking to the server.
 * With them, thinking is on unless `enableThinking` is stored as `false`.
 */
export function resolveOpenAIChatTemplateKwargs(config: LLMProviderConfig): OpenAIChatTemplateKwargs | undefined {
    const settings = config.additionalSettings;
    if (!settings?.['useChatTemplateKwargs']) return undefined;
    return {
        enable_thinking: settings['enableThinking'] !== false,
        reasoning_effort: String(blankToUndefined(settings['reasoningEffort']) ?? OPENAI_DEFAULT_REASONING_EFFORT)
    };
}

/** This provider assumes no address: a key meant for another service must not go to OpenAI. */
const NO_BASE_URL = `The OpenAI-compatible provider needs a base URL, for example ${OPENAI_BASE_URL}`;

/** OpenAI's own API and its regional addresses: newer models there reject `max_tokens`, while many compatible servers know no other name. */
const OPENAI_API = /^https?:\/\/(?:[a-z]{2}\.)?api\.openai\.com(?:[:/]|$)/i;

const GPT_4O_ID = 'gpt-4o';

export const DEFAULT_OPENAI_MODEL_ID = GPT_4O_ID;

export interface OpenAIModelPreset {
    id: string;
    name: string;
    contextSize: number;
    /** api.openai.com short-context rates per 1M tokens. */
    listPrice: Required<Omit<LLMPricingRates, 'cacheStorage'>>;
}

export const OPENAI_MODEL_PRESETS: readonly OpenAIModelPreset[] = [
    { id: GPT_4O_ID,     name: 'GPT-4o',      contextSize: 128_000, listPrice: { input: 2.50, cached: 1.25,  output: 10.00 } },
    { id: 'gpt-4o-mini', name: 'GPT-4o mini', contextSize: 128_000, listPrice: { input: 0.15, cached: 0.075, output: 0.60 } }
];

export class OpenAIProvider implements LLMProvider {
    readonly providerName = 'openai';
    settingsComponentId = 'openai-settings';

    private extractConfig(config: LLMProviderConfig) {
        return {
            baseUrl: normalizeBaseUrl(config.baseUrl),
            apiKey: (config.apiKey ?? '').trim(),
            modelId: blankToUndefined(config.modelId) || DEFAULT_OPENAI_MODEL_ID,
            temperature: blankToUndefined(config.temperature),
            frequencyPenalty: blankToUndefined(config.frequency_penalty),
            presencePenalty: blankToUndefined(config.presence_penalty),
            maxOutputTokens: blankToUndefined(config.maxOutputTokens),
            chatTemplateKwargs: resolveOpenAIChatTemplateKwargs(config)
        };
    }

    isConfigured(config: LLMProviderConfig): boolean {
        return normalizeBaseUrl(config.baseUrl) !== '';
    }

    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities {
        return {
            supportsContextCaching: false,
            supportsThinking: false,
            supportsStructuredOutput: true,
            isLocalProvider: false,
            supportsSpeedMetrics: false,
            // api.openai.com and the major proxies support tools; a profile turns them off for an endpoint that does not.
            ...toolCallCapabilities(config, true)
        };
    }

    /**
     * Convert LLMContent[] to OpenAI chat-completions messages, expanding
     * function-call/response parts into native `tool_calls` (assistant) and
     * `role:'tool'` messages. A single LLMContent that mixes text and tool
     * calls is split into multiple OpenAI messages preserving original order.
     */
    private toOpenAIMessages(systemInstruction: string, contents: LLMContent[]): any[] {
        const messages: any[] = [];
        if (systemInstruction) {
            messages.push({ role: 'system', content: systemInstruction });
        }

        for (const con of pairToolCallIds(contents)) {
            const role = con.role === 'model' ? 'assistant' : con.role;

            if (role === 'user') {
                // User messages may carry functionResponse parts (tool results).
                // Each functionResponse becomes its own role:'tool' message.
                const textParts: string[] = [];
                for (const p of con.parts) {
                    if (p.functionResponse) {
                        const { callId, output } = toolResultPayload(p.functionResponse);
                        messages.push({ role: 'tool', tool_call_id: callId, content: output });
                    } else if (p.text) {
                        textParts.push(p.text);
                    }
                }
                if (textParts.length > 0) {
                    messages.push({ role: 'user', content: textParts.join('\n') });
                }
                continue;
            }

            // assistant: may carry text + functionCall parts together.
            const textParts: string[] = [];
            const toolCalls: any[] = [];
            for (const p of con.parts) {
                if (p.thought) continue; // OpenAI has no analogue for thought parts.
                if (p.functionCall) {
                    toolCalls.push({
                        id: p.functionCall.id,
                        type: 'function',
                        function: {
                            name: p.functionCall.name,
                            arguments: JSON.stringify(p.functionCall.args ?? {})
                        }
                    });
                } else if (p.text) {
                    textParts.push(p.text);
                }
            }
            if (textParts.length === 0 && toolCalls.length === 0) continue;
            const msg: any = { role: 'assistant', content: textParts.length > 0 ? textParts.join('\n') : null };
            if (toolCalls.length > 0) msg.tool_calls = toolCalls;
            messages.push(msg);
        }

        return messages;
    }

    getAvailableModels(config: LLMProviderConfig): LLMModelDefinition[] | Promise<LLMModelDefinition[]> {
        const c = this.extractConfig(config);
        const rates = () => profileRates(config);

        // Known public OpenAI context sizes. Pricing is intentionally left to
        // user-entered values because the OpenAI provider is used for any
        // OpenAI-compatible endpoint (OpenRouter, Together, local proxies, …)
        // where the rate card differs from the upstream.
        const presets: LLMModelDefinition[] = OPENAI_MODEL_PRESETS.map(({ id, name, contextSize }) => ({
            id, name, contextSize, getRates: rates
        }));

        // Surface the user-typed custom model id if it doesn't match a preset
        // so the cost / model-lookup pipeline resolves it.
        if (c.modelId && !presets.find(p => p.id === c.modelId)) {
            presets.push({
                id: c.modelId,
                name: `Custom: ${c.modelId}`,
                getRates: rates
            });
        }

        return presets;
    }

    getDefaultModelId(): string {
        return DEFAULT_OPENAI_MODEL_ID;
    }

    async probe(config: LLMProviderConfig, opts: { signal?: AbortSignal } = {}): Promise<LLMProbeResult> {
        opts.signal?.throwIfAborted();
        const c = this.extractConfig(config);
        if (!c.baseUrl) return { ok: false, reason: 'unreachable', message: NO_BASE_URL };
        return probeModels(c.baseUrl, c.apiKey, opts.signal);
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
        const baseUrl = c.baseUrl;
        if (!baseUrl) throw new Error(NO_BASE_URL);

        const messages = this.toOpenAIMessages(systemInstruction, contents);

        const tools = config.tools && config.tools.length > 0
            ? config.tools.map(t => ({
                type: 'function',
                function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters
                }
            }))
            : undefined;

        const requestBody: Record<string, unknown> = {
            model: c.modelId,
            messages,
            stream: true,
            stream_options: { include_usage: true },
            ...(c.temperature != null ? { temperature: c.temperature } : {}),
            ...(c.frequencyPenalty != null ? { frequency_penalty: c.frequencyPenalty } : {}),
            ...(c.presencePenalty != null ? { presence_penalty: c.presencePenalty } : {}),
            ...(c.maxOutputTokens != null ? { [OPENAI_API.test(baseUrl) ? 'max_completion_tokens' : 'max_tokens']: c.maxOutputTokens } : {}),
            ...(tools ? { tools } : {}),
            ...(config.toolConfig ? { tool_choice: config.toolConfig } : {}),
            ...(config.responseSchema && !tools ? {
                response_format: {
                    type: 'json_schema',
                    json_schema: {
                        name: 'structured_output',
                        strict: true,
                        schema: strictSchema(config.responseSchema)
                    }
                },
            } : {}),
            // Top level of the body: the OpenAI Python SDK's `extra_body` argument is flattened there by the SDK.
            ...(c.chatTemplateKwargs ? { chat_template_kwargs: c.chatTemplateKwargs } : {})
        };

        const response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(c.apiKey)
            },
            body: JSON.stringify(requestBody),
            signal: config.signal
        });

        if (!response.ok) throw await apiError(response, c.apiKey);
        if (!response.body) throw new Error('No response body from server.');

        const toolCallAcc: Record<number, StreamedToolCall> = {};
        let finished = false;
        let refusal = '';

        for await (const data of readSseJson<ChatCompletionChunk>(response.body)) {
            const delta = data.choices?.[0]?.delta;
            const finishReason = data.choices?.[0]?.finish_reason;

            if (delta?.content) {
                yield { text: delta.content };
            }

            if (delta?.refusal) refusal += delta.refusal;

            if (delta?.reasoning_content) {
                yield { text: delta.reasoning_content, thought: true };
            }

            if (Array.isArray(delta?.tool_calls)) {
                for (const tc of delta.tool_calls) {
                    const functionCallDelta = addToolCallPiece(toolCallAcc, tc);
                    if (functionCallDelta) yield { functionCallDelta };
                }
            }

            if (finishReason === 'tool_calls' || (finishReason && Object.keys(toolCallAcc).length > 0)) {
                for (const acc of Object.values(toolCallAcc)) {
                    yield { functionCall: this.finalizeToolCall(acc) };
                }
                for (const k of Object.keys(toolCallAcc)) delete toolCallAcc[k as unknown as number];
            }

            if (finishReason && !finished) {
                finished = true;
                yield { finishReason };
            }

            if (data.usage) {
                const usage = data.usage;
                yield {
                    usageMetadata: {
                        prompt: usage.prompt_tokens || 0,
                        candidates: usage.completion_tokens || 0,
                        cached: usage.prompt_tokens_details?.cached_tokens || 0
                    }
                };
            }
        }

        // Flush any remaining tool_calls if the stream ended without a finish_reason event.
        for (const acc of Object.values(toolCallAcc)) {
            yield { functionCall: this.finalizeToolCall(acc) };
        }
        if (refusal) throw new LLMRefusalError(`The model refused the request: ${refusal}`);
    }

    async countTokens(_providerConfig: LLMProviderConfig, _modelId: string, contents: LLMContent[]): Promise<number> {
        return estimateTokens(contents);
    }

    private finalizeToolCall(acc: StreamedToolCall): LLMFunctionCall {
        return { id: acc.id || undefined, name: acc.name, args: parseToolArguments(acc.argsBuffer) };
    }
}

export * from './responses.js';
