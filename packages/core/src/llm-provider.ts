/**
 * LLM Provider Abstraction Layer
 * Pure TypeScript interfaces for AI/LLM services.
 */

export const DEFAULT_PROVIDER_ID = 'gemini';

export interface LLMContent {
    role: 'user' | 'model' | 'system';
    parts: LLMPart[];
}

export interface LLMFunctionCall {
    /** Required for OpenAI-style providers that thread tool_call_id through tool responses. Optional for Gemini (which does not need correlation ids). */
    id?: string;
    name: string;
    args: Record<string, unknown>;
}

/**
 * A raw, possibly incomplete piece of one call's argument JSON, for progress display and monitoring.
 * The complete `functionCall` chunk still follows and is the only thing to execute.
 * A provider whose API only delivers whole calls (Gemini) never emits it.
 */
export interface LLMFunctionCallDelta {
    /** 0-based position of the call in this response. */
    index: number;
    name: string;
    /** Empty when only the name has arrived. */
    argumentsDelta: string;
}

export interface LLMFunctionResponse {
    /** Echoed from the originating LLMFunctionCall.id when present. Required for OpenAI threading; ignored by Gemini. */
    id?: string;
    name: string;
    response: Record<string, unknown>;
}

export interface LLMFunctionDeclaration {
    name: string;
    description: string;
    /** JSON Schema describing the tool's argument object. */
    parameters: object;
}

export interface LLMImage {
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
    /** Base64, without a `data:` prefix. */
    data: string;
}

export interface LLMPart {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    functionCall?: LLMFunctionCall;
    functionResponse?: LLMFunctionResponse;
    /** Only in a user message, in a part of its own; a request with an image elsewhere is rejected before it is sent. */
    image?: LLMImage;
}

export interface LLMGenerateConfig {
    /**
     * JSON schema of the answer. A key that is not in `required` can be missing from the answer; an object
     * without `required` has only such keys. Where they come among the other keys is up to the provider.
     * Not every provider can enforce every schema, so check the answer.
     */
    responseSchema?: object;
    responseMimeType?: string;
    cachedContentName?: string;
    /** A named side line of prompts; a provider that keeps per-line snapshots (llama.cpp) gives it its own, others ignore it. */
    cacheLane?: string;
    /** Use `cachedContentName` (or the lane's snapshot) without writing back to it; only for a request that continues that snapshot's conversation. */
    cachedContentReadOnly?: boolean;
    tools?: LLMFunctionDeclaration[];
    toolConfig?: object;
    intent?: string;
    maxOutputTokens?: number;
    temperature?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    signal?: AbortSignal;
}

export interface LLMNextTokenConfig
    extends Pick<LLMGenerateConfig, 'intent' | 'signal' | 'cachedContentName' | 'cacheLane' | 'cachedContentReadOnly'> {
    /** How many of the most likely tokens to return. */
    topN: number;
}

export interface LLMTokenCandidate {
    /** The token's text, including any leading space. Empty for a token without text of its own: a control token or part of a multi-byte character. */
    token: string;
    /** Natural log of the token's probability, before sampling settings apply. */
    logprob: number;
}

export interface LLMUsageMetadata {
    /** Every input token of the request, those read from a cache included. */
    prompt: number;
    /** Every output token so far, those of the thinking included. */
    candidates: number;
    cached: number;
    promptSpeed?: number;      // tokens/s
    completionSpeed?: number;  // tokens/s
    totalDuration?: number;    // ms
    promptProgress?: number;   // 0-1
    promptTotal?: number;
    promptProcessed?: number;
    promptCache?: number;
}

/** A chunk without any field says only that the model is still working. */
export interface LLMStreamChunk {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    usageMetadata?: LLMUsageMetadata;
    functionCall?: LLMFunctionCall;
    functionCallDelta?: LLMFunctionCallDelta;
    /**
     * `stop` or `tool_calls` in any case for an answer that ended by itself; anything else is the provider's own
     * value for an answer that was cut. A usage chunk may still follow.
     */
    finishReason?: string;
}

export interface LLMCacheInfo {
    name: string;
    displayName?: string;
    model: string;
    createTime?: number;  // Unix timestamp
    expireTime?: number;  // Unix timestamp
    usageMetadata?: { totalTokenCount: number };
}

export interface LLMPricingRates {
    input: number;
    output: number;
    cached?: number;
    cacheStorage?: number;
}

export interface LLMModelDefinition {
    id: string;
    name: string;
    getRates: (prompt?: number) => LLMPricingRates;
    supportsThinking?: boolean;
    allowedThinkingLevels?: string[];
    thinkingBudgetLevelMapping?: Record<string, number>;
    /**
     * Context window in tokens. For cloud providers this is a fixed
     * per-model value bundled in the preset; for local providers (llama.cpp)
     * it is discovered at runtime from the server's /props endpoint.
     * Callers that want to display a "context usage" bar should read this;
     * undefined/omitted means the window is unknown and UI should hide the
     * bar.
     */
    contextSize?: number;
}

export interface LLMProviderCapabilities {
    supportsContextCaching: boolean;
    supportsThinking: boolean;
    supportsStructuredOutput: boolean;
    isLocalProvider: boolean;
    supportsSpeedMetrics: boolean;
    /**
     * True when the provider's context cache holds the content itself on the
     * server (referenced by name, so the client should OMIT the cached content
     * from subsequent requests — e.g. Gemini explicit caching). False when the
     * cache is a prefix-matched KV snapshot and the client MUST still send the
     * content with every request for the prefix to match (e.g. llama.cpp slot
     * save/restore). Defaults to true when the field is absent for backwards
     * compatibility with providers that pre-date this flag.
     */
    cacheBakesContent?: boolean;
    /**
     * True when the provider can route LLMGenerateConfig.tools to the model's
     * native function-calling API and stream back LLMFunctionCall chunks.
     * `additionalSettings.supportsNativeToolCalls` of the profile decides when
     * it is a boolean. Callers may fall back to JSON-schema (responseSchema)
     * prompting when this is false; a request that carries tools is sent either way.
     * For local providers this depends on the loaded model's chat template
     * supporting tool calls (Hermes / Llama 3.1+ / Qwen 2.5 / Mistral, …);
     * mismatched models will silently degrade to plain text output.
     */
    supportsNativeToolCalls?: boolean;
    /**
     * True when the model can emit multiple tool calls in a single turn
     * (the agent loop sends N tool responses back as one user message,
     * saving N-1 LLM round-trips). Counts only with supportsNativeToolCalls.
     * `additionalSettings.supportsParallelToolCalls` of the profile decides
     * when it is a boolean.
     * For local providers this depends on the chat template — read from
     * /props chat_template_caps.supports_parallel_tool_calls when available.
     */
    supportsParallelToolCalls?: boolean;
    /**
     * Whether the profile's model takes images (`LLMPart.image`). Absent when the provider cannot tell: for a model
     * it does not list, for an OpenAI-compatible server, and for llama.cpp, whose `probe` answers it.
     */
    supportsImageInput?: boolean;
}

export interface LLMProbeSampling {
    temperature?: number;
    topP?: number;
    topK?: number;
    minP?: number;
    repeatPenalty?: number;
}

export type LLMProbeResult =
    | {
        ok: true;
        /** The first entry is the model the server has loaded or uses by default; llama.cpp always returns one
         *  entry, while an OpenAI-compatible server with nothing loaded returns an empty list;
         *  entries without a string id are skipped there. Gemini returns the models that generate content,
         *  those of `getAvailableModels` first and in its order. */
        models: { id: string; contextSize?: number }[];
        /** The server's default sampling values; present only when the server reports them. */
        sampling?: LLMProbeSampling;
        supportsNativeToolCalls?: boolean;
        supportsParallelToolCalls?: boolean;
        /** Whether the loaded model takes images; present only when the server reports it. */
        supportsImageInput?: boolean;
    }
    | {
        ok: false;
        reason: 'unreachable' | 'unauthorized' | 'http' | 'not-this-server';
        /** HTTP status for 'http' and 'unauthorized'; absent for a key that no request can carry. */
        status?: number;
        /** Raw error text for display as plain text. */
        message?: string;
    };

/**
 * The main interface that all LLM providers must implement.
 */
export interface LLMProvider {
    readonly providerName: string;

    /**
     * When the server answers with an error, the error thrown here and by the
     * other methods that reject for it carries the HTTP code in `status`. An
     * error reported inside a running stream has it when the server gives one.
     * A model that declines to answer ends the stream with an `LLMRefusalError`
     * where the service reports that apart from the answer.
     */
    generateContentStream(
        config: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        genConfig: LLMGenerateConfig
    ): AsyncIterable<LLMStreamChunk>;

    /**
     * The most likely first tokens of the model's answer, most likely first,
     * without generating the answer. Only providers that can read token
     * probabilities have this method; its presence is the capability check.
     * Rejects when the server returns no probabilities, so the list is never
     * empty. The profile's settings apply: with thinking on, the first token
     * can belong to the thinking instead of the answer.
     */
    getNextTokenCandidates?(
        config: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        tokenConfig: LLMNextTokenConfig
    ): Promise<LLMTokenCandidate[]>;

    /**
     * The tokens in `contents`, or an estimate from a provider without a
     * counter. Rejects when it cannot count (no API key, a failed request, an
     * answer without a number), so 0 is always an answer. Tool calls and tool
     * results count like text. Images count too; a provider that can only
     * estimate text rejects them. The marks a provider puts around messages, and
     * thinking it sends back, can be missing from the number.
     */
    countTokens(config: LLMProviderConfig, modelId: string, contents: LLMContent[]): Promise<number>;
    isConfigured(config: LLMProviderConfig): boolean;
    /**
     * Reports the provider's capabilities. Most flags are static per provider
     * (e.g. supportsThinking, isLocalProvider) and ignore the config. A flag
     * whose answer depends on the endpoint or the model reads the supplied
     * config (its model id or `additionalSettings`) and gives the provider-wide
     * answer when no config is supplied. Callers that need the answer for a
     * profile must pass that profile's settings; callers that only need static
     * flags may call without arguments.
     */
    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities;
    /**
     * Optional async probe that asks the live endpoint whether it supports
     * native tool calling. Implementations should be cheap (single HTTP
     * round-trip; no inference) and tolerant of failure (return false on any
     * error). Used by callers that want auto-detection on top of the static
     * capability flag — e.g. llama.cpp inspecting `chat_template` from
     * `/props` to detect tool-aware GGUFs.
     */
    probeNativeToolSupport?(config: LLMProviderConfig): Promise<boolean>;
    /**
     * Optional async probe for parallel tool-calling support, separate from
     * probeNativeToolSupport so callers can independently degrade.
     * Implementations should follow the same cheap/tolerant contract.
     */
    probeParallelToolSupport?(config: LLMProviderConfig): Promise<boolean>;
    /**
     * Optional live check of the endpoint: one request, no inference and no
     * cache. Never throws for a failed check, which is reported as
     * `{ ok: false, reason }`; throws the signal's reason when `opts.signal` aborts.
     */
    probe?(config: LLMProviderConfig, opts?: { signal?: AbortSignal }): Promise<LLMProbeResult>;
    getAvailableModels(config: LLMProviderConfig): LLMModelDefinition[] | Promise<LLMModelDefinition[]>;
    getDefaultModelId(): string;
    getPreview?(contents: LLMContent[]): LLMContent[];

    // Context Caching
    /** `null` when the model has no cache to create; rejects when creating it fails. */
    createCache?(config: LLMProviderConfig, modelId: string, systemInstruction: string, contents: LLMContent[], ttlSeconds: number): Promise<LLMCacheInfo | null>;
    getCache?(config: LLMProviderConfig, name: string): Promise<LLMCacheInfo | null>;
    updateCacheTTL?(config: LLMProviderConfig, name: string, ttlSeconds: number): Promise<LLMCacheInfo | null>;
    deleteCache?(config: LLMProviderConfig, name: string): Promise<void>;
    deleteAllCaches?(config: LLMProviderConfig): Promise<number>;

    /**
     * Component identifier for provider-specific settings UI.
     * In this pure TS core, we use a string or a generic reference.
     */
    settingsComponentId?: string;
}

export interface LLMProviderConfig {
    apiKey?: string;
    modelId?: string;
    baseUrl?: string;
    temperature?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    maxOutputTokens?: number;
    inputPrice?: number;
    cacheInputPrice?: number;
    outputPrice?: number;
    additionalSettings?: Record<string, number | string | boolean | null | undefined>;
    maxConcurrentRequests?: number;
    minRequestIntervalMs?: number;
}

export interface LLMConfig {
    id: string;
    name: string;
    provider: string;
    settings: LLMProviderConfig;
}
