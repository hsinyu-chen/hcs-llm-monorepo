import type Anthropic from '@anthropic-ai/sdk';
import type { MessageCreateParamsStreaming, RawMessageStreamEvent, Tool, ToolChoice } from '@anthropic-ai/sdk/resources/messages';
import {
    blankToUndefined,
    countableParts,
    LLMContent,
    LLMGenerateConfig,
    LLMHttpError,
    LLMModelDefinition,
    LLMProbeResult,
    LLMProvider,
    LLMProviderCapabilities,
    LLMProviderConfig,
    LLMRefusalError,
    LLMStreamChunk,
    LLMUsageMetadata,
    parseToolArguments,
    readSseData,
    reportedError,
    toolCallCapabilities,
    untilAborted,
    withoutKey,
    withoutThoughtSignatures
} from '@hcs/llm-core';
import { imageBlock, markForCache, packThinking, ThinkingParam, toMessages } from './messages.js';
import {
    availableModels,
    CLAUDE_MAX_TOKENS,
    DEFAULT_CLAUDE_MODEL_ID,
    resolveClaudeThinkingLevel,
    resolveModelId
} from './models.js';
import { probeModels } from './probe.js';

export {
    CLAUDE_MAX_TOKENS,
    CLAUDE_MODEL_PRESETS,
    CLAUDE_THINKING_LEVELS,
    DEFAULT_CLAUDE_MODEL_ID,
    findClaudePreset,
    resolveClaudeThinkingLevel
} from './models.js';
export type { ClaudeModelPreset, ClaudeThinkingLevel } from './models.js';

export const CLAUDE_BASE_URL = 'https://api.anthropic.com';

type ClaudeSdk = typeof import('./sdk.js');

/** The SDK's own reader leaves out `ping` and ends quietly when the request is aborted, so the stream is read here. */
type StreamEvent = RawMessageStreamEvent | { type: 'ping' } | { type: 'error'; error: { type: string; message: string } };

/** The HTTP code of each error type, which an error inside a running stream comes without. */
const ERROR_STATUS: Readonly<Record<string, number>> = {
    invalid_request_error: 400,
    authentication_error: 401,
    billing_error: 402,
    permission_error: 403,
    not_found_error: 404,
    request_too_large: 413,
    rate_limit_error: 429,
    api_error: 500,
    timeout_error: 504,
    overloaded_error: 529
};

const CUT_OFF = 'The connection to Claude ended before the answer was complete.';

/** Only a connection that was cut leaves an event that is not JSON. */
function parseEvent(payload: string): StreamEvent {
    try {
        return JSON.parse(payload);
    } catch {
        throw new Error(CUT_OFF);
    }
}

function loadSdk(signal?: AbortSignal): Promise<ClaudeSdk> {
    return untilAborted(() => import('./sdk.js'), signal);
}

function normalizeBaseUrl(baseUrl: string | undefined): string {
    return (baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '') || CLAUDE_BASE_URL;
}

interface HeldToolCall {
    index: number;
    id: string;
    name: string;
    argsBuffer: string;
    thinking: ThinkingParam[];
}

/** Collects what the events of one answer say about it as a whole. */
class AnswerState {
    readonly calls: HeldToolCall[] = [];
    stopReason: string | null | undefined;
    refusal: string | undefined;
    private thinking: ThinkingParam[] = [];
    private input = 0;
    private cacheRead = 0;
    private cacheWritten = 0;
    private output = 0;

    /** The part of the event that a caller sees; an empty chunk when there is none. */
    read(event: StreamEvent): LLMStreamChunk {
        switch (event.type) {
            case 'message_start': {
                const { usage } = event.message;
                this.input = usage.input_tokens;
                this.cacheRead = usage.cache_read_input_tokens ?? 0;
                this.cacheWritten = usage.cache_creation_input_tokens ?? 0;
                this.output = usage.output_tokens;
                return {};
            }
            case 'content_block_start': {
                const block = event.content_block;
                if (block.type === 'thinking') this.thinking.push({ type: 'thinking', thinking: block.thinking, signature: block.signature });
                else if (block.type === 'redacted_thinking') this.thinking.push({ type: 'redacted_thinking', data: block.data });
                else if (block.type === 'tool_use') {
                    const call = { index: this.calls.length, id: block.id, name: block.name, argsBuffer: '', thinking: this.thinking };
                    this.calls.push(call);
                    this.thinking = [];
                    return { functionCallDelta: { index: call.index, name: call.name, argumentsDelta: '' } };
                }
                return {};
            }
            case 'content_block_delta':
                return this.readDelta(event.delta);
            case 'message_delta':
                this.stopReason = event.delta.stop_reason;
                this.refusal = event.delta.stop_details?.explanation ?? event.delta.stop_details?.category ?? undefined;
                this.output = event.usage.output_tokens;
                return {};
            default:
                return {};
        }
    }

    private readDelta(delta: Extract<RawMessageStreamEvent, { type: 'content_block_delta' }>['delta']): LLMStreamChunk {
        const thinking = this.thinking.at(-1);
        switch (delta.type) {
            case 'text_delta':
                return { text: delta.text };
            case 'thinking_delta':
                if (thinking?.type === 'thinking') thinking.thinking += delta.thinking;
                return { text: delta.thinking, thought: true };
            case 'signature_delta':
                if (thinking?.type === 'thinking') thinking.signature += delta.signature;
                return {};
            case 'input_json_delta': {
                const call = this.calls.at(-1);
                if (!call) return {};
                call.argsBuffer += delta.partial_json;
                return { functionCallDelta: { index: call.index, name: call.name, argumentsDelta: delta.partial_json } };
            }
            default:
                return {};
        }
    }

    usage(): LLMUsageMetadata {
        return {
            prompt: this.input + this.cacheWritten + this.cacheRead,
            candidates: this.output,
            cached: this.cacheRead
        };
    }
}

export class ClaudeProvider implements LLMProvider {
    readonly providerName = 'claude';
    settingsComponentId = 'claude-settings';

    private apiKey(config: LLMProviderConfig): string {
        return (config.apiKey ?? '').trim();
    }

    isConfigured(config: LLMProviderConfig): boolean {
        return !!this.apiKey(config);
    }

    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities {
        return {
            supportsContextCaching: false,
            supportsThinking: true,
            supportsStructuredOutput: true,
            isLocalProvider: false,
            supportsSpeedMetrics: false,
            supportsImageInput: true,
            ...toolCallCapabilities(config, true)
        };
    }

    getAvailableModels(config: LLMProviderConfig): LLMModelDefinition[] {
        return availableModels(config);
    }

    getDefaultModelId(): string {
        return DEFAULT_CLAUDE_MODEL_ID;
    }

    async probe(config: LLMProviderConfig, opts: { signal?: AbortSignal } = {}): Promise<LLMProbeResult> {
        return probeModels(normalizeBaseUrl(config.baseUrl), this.apiKey(config), opts.signal);
    }

    /** Counts the contents as one message: a history that stops at a tool call is not a request the API would count. */
    async countTokens(config: LLMProviderConfig, modelId: string, contents: LLMContent[]): Promise<number> {
        const { text, images } = countableParts(contents);
        const hasText = !!text.trim();
        if (!hasText && images.length === 0) return 0;
        const { sdk, client } = await this.connect(config);
        try {
            const count = await client.messages.countTokens({
                model: blankToUndefined(modelId) ?? resolveModelId(config),
                messages: [{
                    role: 'user',
                    content: images.length === 0 ? text : [...images.map(imageBlock), ...(hasText ? [{ type: 'text' as const, text }] : [])]
                }]
            });
            return count.input_tokens;
        } catch (e) {
            throw this.toError(sdk, e, config);
        }
    }

    getPreview(contents: LLMContent[]): LLMContent[] {
        return withoutThoughtSignatures(contents);
    }

    private async connect(config: LLMProviderConfig, signal?: AbortSignal): Promise<{ sdk: ClaudeSdk; client: Anthropic }> {
        const apiKey = this.apiKey(config);
        if (!apiKey) throw new Error('Claude API key is required');
        const sdk = await loadSdk(signal);
        return { sdk, client: sdk.createClient(apiKey, normalizeBaseUrl(config.baseUrl)) };
    }

    private buildRequest(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMGenerateConfig,
        toSchema: ClaudeSdk['outputSchema']
    ): MessageCreateParamsStreaming {
        const model = resolveModelId(providerConfig);
        const level = resolveClaudeThinkingLevel(providerConfig);
        const tools = config.tools?.map((t): Tool => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters as Tool.InputSchema,
            eager_input_streaming: true
        })) ?? [];
        const messages = toMessages(contents, tools.length > 0);
        const schema = config.responseSchema && tools.length === 0 ? toSchema(config.responseSchema) : undefined;
        const toolChoice = config.toolConfig as ToolChoice | undefined
            ?? (toolCallCapabilities(providerConfig, true).supportsParallelToolCalls ? undefined : { type: 'auto', disable_parallel_tool_use: true });

        return {
            model,
            stream: true,
            max_tokens: config.maxOutputTokens || blankToUndefined(providerConfig.maxOutputTokens) || CLAUDE_MAX_TOKENS,
            ...(systemInstruction.trim() ? {
                system: [{ type: 'text', text: systemInstruction, cache_control: { type: 'ephemeral', ttl: '1h' } }]
            } : {}),
            // Every step of a tool loop repeats the messages of the step before it; other requests share no more than the system prompt.
            messages: tools.length > 0 ? markForCache(messages) : messages,
            ...(tools.length > 0 ? { tools, ...(toolChoice ? { tool_choice: toolChoice } : {}) } : {}),
            thinking: { type: 'adaptive', display: 'summarized' },
            ...(level || schema ? {
                output_config: { ...(level ? { effort: level } : {}), ...(schema ? { format: { type: 'json_schema', schema } } : {}) }
            } : {})
        };
    }

    async *generateContentStream(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        const { signal } = config;
        const { sdk, client } = await this.connect(providerConfig, signal);
        const request = this.buildRequest(providerConfig, contents, systemInstruction, config, sdk.outputSchema);

        try {
            const { body } = await client.messages.create(request, { signal }).asResponse();
            if (!body) throw new Error('No response body from server.');
            yield* this.readAnswer(body, !!request.tools, signal);
        } catch (e) {
            throw signal?.aborted ? signal.reason : this.toError(sdk, e, providerConfig);
        }
    }

    private async *readAnswer(body: ReadableStream<Uint8Array>, keepThinking: boolean, signal: AbortSignal | undefined): AsyncGenerator<LLMStreamChunk> {
        const answer = new AnswerState();
        for await (const payload of readSseData(body)) {
            signal?.throwIfAborted();
            const event = parseEvent(payload);
            if (event.type === 'error') {
                throw reportedError(`Claude stream error (${event.error.type}): ${event.error.message}`, ERROR_STATUS[event.error.type]);
            }
            yield answer.read(event);
        }

        const usageMetadata = answer.usage();
        switch (answer.stopReason) {
            case 'end_turn':
            case 'stop_sequence':
                yield { usageMetadata, finishReason: 'stop' };
                break;
            case 'tool_use':
                for (const { id, name, argsBuffer, thinking } of answer.calls) {
                    const thoughtSignature = keepThinking ? packThinking(thinking) : undefined;
                    yield { functionCall: { id, name, args: parseToolArguments(argsBuffer) }, ...(thoughtSignature ? { thoughtSignature } : {}) };
                }
                yield { usageMetadata, finishReason: 'tool_calls' };
                break;
            case 'refusal':
                yield { usageMetadata };
                throw new LLMRefusalError(`Claude refused the request${answer.refusal ? `: ${answer.refusal}` : '.'}`);
            case 'schema_enforcement_failed':
                yield { usageMetadata };
                throw new Error('Claude could not write an answer in the requested format. Sending the request again can work.');
            case null:
            case undefined:
                throw new Error(CUT_OFF);
            default:
                yield { usageMetadata, finishReason: answer.stopReason };
        }
    }

    private toError(sdk: ClaudeSdk, error: unknown, config: LLMProviderConfig): unknown {
        // A browser's own network error is what tells the caller that the service was not reached.
        if (error instanceof sdk.APIConnectionError) return error.cause ?? error;
        if (!(error instanceof sdk.APIError) || error.status === undefined) return error;
        const text = withoutKey(error.error ? JSON.stringify(error.error) : error.message, this.apiKey(config));
        return new LLMHttpError(`Claude API error (${error.status}): ${text}`, error.status);
    }
}
