import {
    LLMProvider,
    LLMProviderCapabilities,
    LLMProviderConfig,
    LLMContent,
    LLMFunctionCall,
    LLMGenerateConfig,
    LLMNextTokenConfig,
    LLMStreamChunk,
    LLMTokenCandidate,
    LLMModelDefinition,
    LLMCacheInfo,
    LLMProbeResult,
    LLMProbeSampling,
    ChatCompletionChunk,
    StreamedToolCall,
    addToolCallPiece,
    pairToolCallIds,
    parseToolArguments,
    prepareSchema,
    probeJson,
    readSseJson,
    toolResultPayload
} from '@hcs/llm-core';

interface PropsShape {
    modelAlias: string | null;
    contextSize: number | null;
    chatTemplate: string | null;
    chatTemplateCaps: {
        supports_tools?: boolean;
        supports_tool_calls?: boolean;
        supports_parallel_tool_calls?: boolean;
    } | null;
    /** Server defaults from `default_generation_settings.params`; null when it reports none. */
    sampling: LLMProbeSampling | null;
    /** Every llama-server /props response has `default_generation_settings`. */
    hasGenerationSettings: boolean;
    /** `total_slots`; null when the server reports none. */
    totalSlots: number | null;
}

/** A stream chunk with the fields llama-server adds. */
interface LlamaChatChunk extends ChatCompletionChunk {
    timings?: {
        cache_n?: number;
        prompt_n?: number;
        prompt_per_second?: number;
        predicted_n?: number;
        predicted_per_second?: number;
    };
    prompt_progress?: { total: number; cache: number; processed: number; time_ms: number };
}

type LlamaConfig = ReturnType<typeof extractConfig>;

type SnapshotOptions = Pick<LLMGenerateConfig, 'signal' | 'cachedContentName' | 'cacheLane' | 'cachedContentReadOnly'>;

const EMPTY_PROPS: PropsShape = {
    modelAlias: null,
    contextSize: null,
    chatTemplate: null,
    chatTemplateCaps: null,
    sampling: null,
    hasGenerationSettings: false,
    totalSlots: null
};

/** The one slot the provider generates in, restores into and saves from. */
const LLAMA_SLOT_ID = 0;

const SAMPLING_PARAMS: [keyof LLMProbeSampling, string][] = [
    ['temperature', 'temperature'],
    ['topP', 'top_p'],
    ['topK', 'top_k'],
    ['minP', 'min_p'],
    ['repeatPenalty', 'repeat_penalty']
];

function parseProps(data: any): PropsShape {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return EMPTY_PROPS;

    let modelAlias: string | null = null;
    if (data.model_alias) {
        modelAlias = data.model_alias;
    } else if (data.model_path) {
        modelAlias = String(data.model_path).split(/[/\\]/).pop() || data.model_path;
    }

    const generation = data.default_generation_settings;
    const hasGenerationSettings = !!generation && typeof generation === 'object';

    // llama.cpp server reports context size in a few historical
    // locations depending on version — try them in order.
    const rawCtx =
        data.n_ctx ??
        generation?.n_ctx ??
        generation?.params?.n_ctx ??
        null;
    const contextSize = typeof rawCtx === 'number' && rawCtx > 0 ? rawCtx : null;

    const chatTemplate = typeof data.chat_template === 'string' ? data.chat_template : null;
    // Newer llama-server builds parse the chat template and expose
    // structured booleans here. Older builds omit it entirely.
    const chatTemplateCaps = data.chat_template_caps && typeof data.chat_template_caps === 'object'
        ? data.chat_template_caps as PropsShape['chatTemplateCaps']
        : null;

    const params = hasGenerationSettings ? generation.params : undefined;
    let sampling: LLMProbeSampling | null = null;
    if (params && typeof params === 'object') {
        for (const [field, key] of SAMPLING_PARAMS) {
            if (typeof params[key] === 'number') (sampling ??= {})[field] = params[key];
        }
    }

    const totalSlots = Number.isInteger(data.total_slots) && data.total_slots > 0 ? data.total_slots as number : null;

    return { modelAlias, contextSize, chatTemplate, chatTemplateCaps, sampling, hasGenerationSettings, totalSlots };
}

function toolSupportFromProps(props: PropsShape): { supportsNativeToolCalls: boolean; supportsParallelToolCalls: boolean } {
    const caps = props.chatTemplateCaps;
    return {
        supportsNativeToolCalls: caps
            ? !!(caps.supports_tools && caps.supports_tool_calls)
            : detectToolSupportFromTemplate(props.chatTemplate),
        supportsParallelToolCalls: !!caps?.supports_parallel_tool_calls
    };
}

function detectToolSupportFromTemplate(chatTemplate: string | null): boolean {
    if (!chatTemplate) return false;
    // Tokens / keywords that appear in tool-aware chat templates:
    //   <tool_call>          — Hermes-2-Pro, Qwen 2.5
    //   <|python_tag|>       — Llama 3.1+
    //   [TOOL_CALLS] / [AVAILABLE_TOOLS] — Mistral / Mixtral
    //   tool_call_id         — generic OpenAI-shape templates
    return /<tool_call>|<\|python_tag\|>|\[TOOL_CALLS\]|\[AVAILABLE_TOOLS\]|tool_call_id/i.test(chatTemplate);
}

interface PropsCacheEntry {
    /** Resolved value when the fetch completed; null while in-flight. */
    value: PropsShape | null;
    /** Pending promise when in-flight; absent once resolved (so further hits read `value`). */
    pending?: Promise<PropsShape>;
    /** Unix-ms timestamp after which the cached value is treated as stale. */
    expiresAt: number;
}

/** Time-to-live for /props cache entries. Two competing concerns:
 *    - Long enough to absorb the burst of callers (getAvailableModels,
 *      probeNativeToolSupport, probeParallelToolSupport, generateContentStream,
 *      agentContextInfo) at page-load and across rapid signal updates.
 *    - Short enough that a server-side model swap surfaces quickly so we
 *      don't keep showing stale chat_template_caps / contextSize / modelAlias
 *      to the user.
 *  10s is the chosen balance: page-load callers all fire within <500ms so
 *  they fully share the cached entry, but the staleness window is short
 *  enough that the user notices a swap within ~10s of next interaction.
 *  The UI's "🔄 refresh" button bypasses this via invalidatePropsCache. */
const PROPS_CACHE_TTL_MS = 10_000;

/** Minimum cache lifetime after a fetchProps resolves. The TTL clock starts
 *  at request time (so page-load bursts get the maximum shared window), but
 *  a worst-case slow response — notably a /props timeout that runs the full
 *  PROPS_TIMEOUT_MS — would otherwise resolve at the exact expiry moment,
 *  giving zero post-resolve cache lifetime. The next caller would bypass
 *  cache and trigger another full-timeout hang. This floor guarantees that
 *  every resolved value (success or empty) survives at least this long. */
const PROPS_CACHE_POST_RESOLVE_FLOOR_MS = 2_000;

/** Thinking budget in tokens sent as `reasoning_budget_tokens` for each reasoning effort. */
export const LLAMA_REASONING_BUDGETS = { low: 512, medium: 2048, high: 8192 } as const;

/** Reasoning effort used when the profile sets none, or one that is not in `LLAMA_REASONING_BUDGETS`. */
export const LLAMA_DEFAULT_REASONING_EFFORT: keyof typeof LLAMA_REASONING_BUDGETS = 'medium';

/** The reasoning effort a stored `reasoningEffort` value stands for: a key of
 *  `LLAMA_REASONING_BUDGETS` as is, anything else `LLAMA_DEFAULT_REASONING_EFFORT`. */
export function resolveLlamaReasoningEffort(value: unknown): keyof typeof LLAMA_REASONING_BUDGETS {
    return typeof value === 'string' && Object.hasOwn(LLAMA_REASONING_BUDGETS, value)
        ? value as keyof typeof LLAMA_REASONING_BUDGETS
        : LLAMA_DEFAULT_REASONING_EFFORT;
}

/** The server root: llama-server serves /props, /tokenize and /slots there and
 *  the chat endpoint under /v1, so a pasted OpenAI-style `…/v1` URL is accepted too. */
function normalizeBaseUrl(baseUrl: string | undefined): string {
    const root = (baseUrl ?? '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
    return root || 'http://localhost:8080';
}

function extractConfig(config: LLMProviderConfig) {
    const cleanStr = (val: any) => (typeof val === 'string' && val.trim() === '') ? undefined : val;
    const settings = config.additionalSettings || {};

    return {
        baseUrl: normalizeBaseUrl(config.baseUrl),
        modelId: cleanStr(config.modelId) || 'local-model',
        temperature: cleanStr(config.temperature) as number | undefined,
        frequencyPenalty: cleanStr(config.frequency_penalty) as number | undefined,
        presencePenalty: cleanStr(config.presence_penalty) as number | undefined,
        maxOutputTokens: cleanStr(config.maxOutputTokens) as number | undefined,
        inputPrice: cleanStr(config.inputPrice) as number | undefined,
        cacheInputPrice: cleanStr(config.cacheInputPrice) as number | undefined,
        outputPrice: cleanStr(config.outputPrice) as number | undefined,
        topP: cleanStr(settings['topP']) as number | undefined,
        topK: cleanStr(settings['topK']) as number | undefined,
        minP: cleanStr(settings['minP']) as number | undefined,
        repetitionPenalty: cleanStr(settings['repetitionPenalty']) as number | undefined,
        enableThinking: (settings['enableThinking'] === undefined ? false : settings['enableThinking']) as boolean,
        reasoningEffort: resolveLlamaReasoningEffort(settings['reasoningEffort']),
        persistSlot: settings['enableCacheSlot'] !== false
    };
}

export class LlamaCppProvider implements LLMProvider {
    readonly providerName = 'llama.cpp';
    settingsComponentId = 'llama-settings';

    /** Per-baseUrl cache. Static so all instances share — page-load callers
     *  may construct multiple LlamaCppProvider instances (registry +
     *  settings-UI new-up) but they all hit the same server. */
    private static propsCache = new Map<string, PropsCacheEntry>();

    /** Per-baseUrl serialization for countTokens — a "burst" is the run of
     *  chained calls sharing one queue tail AND one AbortController.
     *
     *  Why serialize: llama.cpp tokenizes on the main slot synchronously
     *  with generation; firing N parallel /tokenize while a turn is
     *  generating stalls them all. Chaining requests onto the previous tail
     *  keeps the server at most one /tokenize deep and avoids DoSing the
     *  slot.
     *
     *  Why share the AC: the failure mode that triggered this is "server is
     *  dead". With a per-task AC, peer 1 hits its 10s timeout, peer 2 then
     *  burns its own 10s, peer 3 the same — N files behind a hung server =
     *  N × 10s of `status=loading` UI lockout. Sharing one AC means the
     *  first peer's timeout aborts every chained peer at once: the whole
     *  burst fails in ~10s regardless of queue depth.
     *
     *  Lifecycle: entry stays in the map until the last task in the chain
     *  settles (queue empty). At that point the entry is removed, so the
     *  next caller gets a fresh AC — recoverable if the server comes back.
     *  Keyed by baseUrl: two profiles pointing at the same server share. */
    private static countTokenBursts = new Map<string, { ac: AbortController; tail: Promise<unknown> }>();

    /** Per-attempt /tokenize timeout. Below this, a hung server (e.g. queued
     *  behind a long generation) freezes any caller that puts the app's
     *  `status` into `'loading'` — which then disables the profile picker
     *  and locks the user out of switching to a working profile. */
    private static readonly TOKENIZE_TIMEOUT_MS = 10_000;

    /** /props timeout. No queue needed here — `propsCache` already dedups
     *  in-flight callers, so a single fetch covers the page-load burst.
     *  But without a timeout, a hung /props leaves the cache entry pending
     *  forever and every joined caller hangs with it. With the timeout,
     *  doFetchProps's catch returns empty and the cache resolves cleanly. */
    private static readonly PROPS_TIMEOUT_MS = 10_000;

    /** Cap on each slot restore and save inside a generation. At the cap the
     *  provider stops waiting and carries on with the generation. */
    private static readonly SLOT_SNAPSHOT_TIMEOUT_MS = 120_000;

    /** The snapshot slot 0 holds, per normalized baseUrl; no key = unknown.
     *  Static so every instance in the tab shares one record per server. */
    private static slotHolds = new Map<string, string>();

    /** Normalized baseUrls whose slot actions answered 501 (no `--slot-save-path`). */
    private static slotSnapshotsUnsupported = new Set<string>();

    /** Force the next fetchProps for `baseUrl` (or all baseUrls if omitted) to
     *  bypass the cache, and try slot snapshots on it again. Call this from UI
     *  affordances that imply the user expects a fresh read — e.g. the
     *  "🔄 refresh from server" button. */
    static invalidatePropsCache(baseUrl?: string): void {
        if (baseUrl === undefined) {
            LlamaCppProvider.propsCache.clear();
            LlamaCppProvider.slotSnapshotsUnsupported.clear();
        } else {
            const key = normalizeBaseUrl(baseUrl);
            LlamaCppProvider.propsCache.delete(key);
            LlamaCppProvider.slotSnapshotsUnsupported.delete(key);
        }
    }

    isConfigured(config: LLMProviderConfig): boolean {
        return !!(config.baseUrl && config.baseUrl.trim());
    }

    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities {
        // llama.cpp tool support is per-GGUF (chat template). The static
        // default is conservative (false); callers may override per profile
        // via additionalSettings.supportsNativeToolCalls, and async callers
        // can use probeNativeToolSupport() to auto-detect from the loaded
        // chat_template.
        const flag = config?.additionalSettings?.['supportsNativeToolCalls'];
        const supportsNativeToolCalls = typeof flag === 'boolean' ? flag : false;
        const parallelFlag = config?.additionalSettings?.['supportsParallelToolCalls'];
        const supportsParallelToolCalls = typeof parallelFlag === 'boolean'
            ? parallelFlag
            : false; // Conservative default; the async probe upgrades this when chat_template_caps says yes.
        return {
            supportsContextCaching: true,
            supportsThinking: true,
            supportsStructuredOutput: true,
            isLocalProvider: true,
            supportsSpeedMetrics: true,
            cacheBakesContent: false,
            supportsNativeToolCalls,
            supportsParallelToolCalls
        };
    }

    /**
     * Ask the live endpoint whether the loaded GGUF supports native tool
     * calling. Two signals are checked in order:
     *
     *   1. `/props` -> `chat_template_caps`. Recent llama.cpp versions parse
     *      the chat template themselves and surface explicit booleans
     *      (`supports_tools`, `supports_tool_calls`). When present this is
     *      authoritative — no regex guesswork needed.
     *   2. `/props` -> `chat_template` (string). Fallback for older
     *      llama-server builds that predate `chat_template_caps`. We scan
     *      for tool-related tokens that appear in tool-aware templates
     *      (Hermes-2-Pro, Llama-3.1+, Qwen 2.5+, Mistral).
     *
     * Errors return false so callers safely fall back to JSON-schema mode.
     */
    async probeNativeToolSupport(config: LLMProviderConfig): Promise<boolean> {
        const { baseUrl } = extractConfig(config);
        return toolSupportFromProps(await this.fetchProps(baseUrl)).supportsNativeToolCalls;
    }

    /**
     * Reads `chat_template_caps.supports_parallel_tool_calls` when the live
     * llama-server build exposes it. Older builds without `chat_template_caps`
     * are conservatively reported as false (no regex fallback — the chat
     * template wording for parallel calls is not stable enough to detect).
     */
    async probeParallelToolSupport(config: LLMProviderConfig): Promise<boolean> {
        const { baseUrl } = extractConfig(config);
        return toolSupportFromProps(await this.fetchProps(baseUrl)).supportsParallelToolCalls;
    }

    /** Reads `/props` directly, bypassing `propsCache`, so the result reflects the server as it is now. */
    async probe(config: LLMProviderConfig, opts: { signal?: AbortSignal } = {}): Promise<LLMProbeResult> {
        const c = extractConfig(config);
        const res = await probeJson(`${c.baseUrl}/props`, {}, opts.signal);
        if (!res.ok) return res.failure;

        const props = parseProps(res.json);
        if (!props.hasGenerationSettings) return { ok: false, reason: 'not-this-server', message: res.snippet };

        return {
            ok: true,
            models: [{
                id: props.modelAlias || c.modelId,
                ...(props.contextSize !== null ? { contextSize: props.contextSize } : {})
            }],
            ...(props.sampling ? { sampling: props.sampling } : {}),
            ...toolSupportFromProps(props)
        };
    }

    /**
     * Convert LLMContent[] to OpenAI-compatible chat messages for llama.cpp's
     * /v1/chat/completions endpoint. Identical contract to the OpenAI provider:
     * functionCall parts become assistant.tool_calls, functionResponse parts
     * become role:'tool' messages.
     */
    private toOpenAIMessages(systemInstruction: string, contents: LLMContent[]): any[] {
        const messages: any[] = [];
        if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });

        for (const con of pairToolCallIds(contents)) {
            const role = con.role === 'model' ? 'assistant' : con.role;

            if (role === 'user') {
                const textParts: string[] = [];
                for (const p of con.parts) {
                    if (p.functionResponse) {
                        const { callId, output } = toolResultPayload(p.functionResponse);
                        messages.push({ role: 'tool', tool_call_id: callId, content: output });
                    } else if (p.text) {
                        textParts.push(p.text);
                    }
                }
                if (textParts.length > 0) messages.push({ role: 'user', content: textParts.join('\n') });
                continue;
            }

            const textParts: string[] = [];
            const toolCalls: any[] = [];
            for (const p of con.parts) {
                if (p.thought) continue;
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

    private finalizeToolCall(acc: StreamedToolCall): LLMFunctionCall {
        return { id: acc.id || undefined, name: acc.name, args: parseToolArguments(acc.argsBuffer) };
    }

    async getAvailableModels(config: LLMProviderConfig): Promise<LLMModelDefinition[]> {
        const c = extractConfig(config);

        // Fetch both the model alias and the context window from /props in
        // one round trip; both are dynamic (depend on how the server was
        // launched) so we can't bake them into a static preset.
        const props = await this.fetchProps(c.baseUrl);
        const modelId = props.modelAlias || c.modelId || 'local-model';

        return [
            {
                id: modelId,
                name: `Local Model (${modelId})`,
                contextSize: props.contextSize ?? undefined,
                getRates: () => ({
                    input: c.inputPrice ?? 0,
                    output: c.outputPrice ?? 0,
                    cached: c.cacheInputPrice ?? 0,
                    cacheStorage: 0
                })
            }
        ];
    }

    private async fetchProps(baseUrl: string): Promise<PropsShape> {
        // In-flight dedup + short TTL. The page-load burst (getAvailableModels +
        // both probes + generateContentStream + agentContextInfo) all hits within
        // milliseconds, so without dedup we'd issue ~5 identical /props
        // requests per profile. With this cache, the first caller fetches and
        // every other caller awaits the same promise.
        const now = Date.now();
        const cached = LlamaCppProvider.propsCache.get(baseUrl);
        if (cached && cached.expiresAt > now) {
            if (cached.pending) return cached.pending;
            if (cached.value) return cached.value;
        }

        const promise = this.doFetchProps(baseUrl);
        LlamaCppProvider.propsCache.set(baseUrl, {
            value: null,
            pending: promise,
            expiresAt: now + PROPS_CACHE_TTL_MS
        });
        const value = await promise;
        // Replace the in-flight entry with the resolved value. The TTL clock
        // started at request time so page-load bursts get the longest shared
        // window, BUT a worst-case slow resolution (notably a full-timeout
        // /props that takes PROPS_TIMEOUT_MS) would land at or past the
        // original expiresAt, leaving zero post-resolve cache lifetime. Floor
        // it so every resolved value survives at least the floor window —
        // otherwise the next caller arriving 1ms later bypasses cache and
        // triggers another full-timeout hang.
        const existing = LlamaCppProvider.propsCache.get(baseUrl);
        if (existing && existing.pending === promise) {
            LlamaCppProvider.propsCache.set(baseUrl, {
                value,
                expiresAt: Math.max(existing.expiresAt, Date.now() + PROPS_CACHE_POST_RESOLVE_FLOOR_MS)
            });
        }
        return value;
    }

    private async doFetchProps(baseUrl: string): Promise<PropsShape> {
        try {
            const response = await this.fetchWithTimeout(`${baseUrl}/props`, {}, {
                timeoutMs: LlamaCppProvider.PROPS_TIMEOUT_MS,
                onTimeoutError: () => new Error(`Props fetch timed out after ${LlamaCppProvider.PROPS_TIMEOUT_MS}ms`)
            });
            if (!response.ok) return EMPTY_PROPS;
            return parseProps(await response.json());
        } catch (e) {
            // Used to be a silent swallow that covered every failure mode
            // (4xx, parse, net, and now timeout). Warn here so a hung/dead
            // server is visible without changing the graceful-degrade
            // contract (empty PropsShape on any failure).
            console.warn(`[LlamaCpp] /props fetch failed for ${baseUrl}:`, e);
            return EMPTY_PROPS;
        }
    }

    getDefaultModelId(): string {
        return 'local-model';
    }

    async *generateContentStream(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        const c = extractConfig(providerConfig);
        const baseUrl = c.baseUrl;
        const props = await this.fetchProps(baseUrl);

        let n_keep = -1;
        try {
            if (systemInstruction) {
                n_keep = await this.countTokens(providerConfig, c.modelId, [
                    { role: 'system', parts: [{ text: systemInstruction }] }
                ]);
            }
        } catch {}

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
            ...this.chatBody(c, props, systemInstruction, contents),
            stream: true,
            stream_options: { include_usage: true },
            return_progress: true,
            n_keep: n_keep,
            ...(c.maxOutputTokens != null ? { max_tokens: c.maxOutputTokens } : {}),
            ...(tools ? { tools } : {}),
            ...(config.toolConfig ? { tool_choice: config.toolConfig } : {}),
            ...(config.responseSchema && !tools ? {
                response_format: {
                    type: 'json_schema',
                    json_schema: {
                        name: 'structured_output',
                        strict: true,
                        schema: prepareSchema(config.responseSchema)
                    }
                }
            } : {})
        };

        const snapshotName = await this.restoreSnapshot(c, config);
        const response = await this.postChat(baseUrl, requestBody, config.signal);
        if (!response.body) throw new Error('No response body');

        const toolCallAcc: Record<number, StreamedToolCall> = {};
        let finished = false;

        for await (const data of readSseJson<LlamaChatChunk>(response.body)) {
            const delta = data.choices?.[0]?.delta;
            const finishReason = data.choices?.[0]?.finish_reason;
            if (delta?.content) yield { text: delta.content };
            if (delta?.reasoning_content) yield { text: delta.reasoning_content, thought: true };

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

            if (data.usage || data.timings || data.prompt_progress) {
                const usage = data.usage;
                const timings = data.timings;
                const progress = data.prompt_progress;
                yield {
                    usageMetadata: {
                        prompt: (timings?.prompt_n !== undefined
                            ? (timings.prompt_n + (timings.cache_n || 0))
                            : (usage?.prompt_tokens ?? progress?.total)) || 0,
                        candidates: (timings?.predicted_n ?? usage?.completion_tokens) || 0,
                        cached: (timings?.cache_n ?? usage?.prompt_tokens_details?.cached_tokens ?? progress?.cache) || 0,
                        promptSpeed: timings?.prompt_per_second ?? (progress?.time_ms ? (progress.processed / (progress.time_ms / 1000)) : undefined),
                        completionSpeed: timings?.predicted_per_second,
                        promptProgress: progress && progress.total > 0 ? (progress.processed / progress.total) : undefined,
                        promptTotal: progress?.total,
                        promptProcessed: progress?.processed,
                        promptCache: progress?.cache
                    }
                };
            }
        }

        // Flush any remaining tool_calls if the stream ended without a finish_reason event.
        for (const acc of Object.values(toolCallAcc)) {
            yield { functionCall: this.finalizeToolCall(acc) };
        }

        await this.keepSnapshot(baseUrl, snapshotName, config);
    }

    async getNextTokenCandidates(
        providerConfig: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        config: LLMNextTokenConfig
    ): Promise<LLMTokenCandidate[]> {
        const c = extractConfig(providerConfig);
        const props = await this.fetchProps(c.baseUrl);
        const requestBody = {
            ...this.chatBody(c, props, systemInstruction, contents),
            max_tokens: 1,
            logprobs: true,
            top_logprobs: config.topN
        };

        const snapshotName = await this.restoreSnapshot(c, config);
        const response = await this.postChat(c.baseUrl, requestBody, config.signal);
        const data = await response.json();
        await this.keepSnapshot(c.baseUrl, snapshotName, config);

        const top: LLMTokenCandidate[] = data.choices?.[0]?.logprobs?.content?.[0]?.top_logprobs ?? [];
        if (top.length === 0) throw new Error('llama.cpp returned no token probabilities');
        return top.map(({ token, logprob }) => ({ token, logprob }));
    }

    /** The request fields every chat completion shares: model, messages, slot, sampling and thinking. */
    private chatBody(
        c: LlamaConfig,
        props: PropsShape,
        systemInstruction: string,
        contents: LLMContent[]
    ): Record<string, unknown> {
        return {
            model: c.modelId === 'local-model' && props.modelAlias ? props.modelAlias : c.modelId,
            messages: this.toOpenAIMessages(systemInstruction, contents),
            cache_prompt: true,
            // A single-slot server gets no id_slot: with it, llama-server no longer fills an empty slot from its RAM prompt cache.
            ...(props.totalSlots !== null && props.totalSlots >= 2 ? { id_slot: LLAMA_SLOT_ID } : {}),
            ...(c.temperature != null ? { temperature: c.temperature } : {}),
            ...(c.frequencyPenalty != null ? { frequency_penalty: c.frequencyPenalty } : {}),
            ...(c.presencePenalty != null ? { presence_penalty: c.presencePenalty } : {}),
            ...(c.topP != null ? { top_p: c.topP } : {}),
            ...(c.topK != null ? { top_k: c.topK } : {}),
            ...(c.minP != null ? { min_p: c.minP } : {}),
            // llama-server's sampling field is `repeat_penalty`; it has no `repetition_penalty` alias.
            ...(c.repetitionPenalty != null ? { repeat_penalty: c.repetitionPenalty } : {}),
            chat_template_kwargs: { enable_thinking: c.enableThinking },
            ...(c.enableThinking ? { reasoning_budget_tokens: LLAMA_REASONING_BUDGETS[c.reasoningEffort] } : {})
        };
    }

    /** POSTs a chat completion; an error status throws with the server's message. */
    private async postChat(baseUrl: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
        LlamaCppProvider.slotHolds.delete(baseUrl);
        const response = await fetch(`${baseUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal
        });
        if (response.ok) return response;

        let errorMsg = `llama.cpp OAI error (${response.status})`;
        try {
            const text = await response.text();
            console.error('LlamaCpp OAI Error Details:', text);
            if (text) {
                try {
                    const json = JSON.parse(text);
                    errorMsg += `: ${json.error?.message || json.message || text}`;
                } catch {
                    errorMsg += `: ${text}`;
                }
            }
        } catch {}
        throw new Error(errorMsg);
    }

    /** Puts the snapshot the request asks for into slot 0 unless it is already there. Returns the
     *  snapshot's name, or undefined when the request goes without one. */
    private async restoreSnapshot(c: LlamaConfig, config: SnapshotOptions): Promise<string | undefined> {
        const name = typeof config.cacheLane === 'string' && config.cacheLane.length > 0
            ? this.deriveSlotFilename(c.baseUrl, c.modelId, config.cacheLane)
            : typeof config.cachedContentName === 'string' && config.cachedContentName.length > 0
                ? config.cachedContentName
                : undefined;
        if (name === undefined || !c.persistSlot || LlamaCppProvider.slotSnapshotsUnsupported.has(c.baseUrl)) return undefined;
        if (LlamaCppProvider.slotHolds.get(c.baseUrl) === name) return name;
        return await this.slotSnapshot('restore', c.baseUrl, name, config.signal) === 'unsupported' ? undefined : name;
    }

    /** Records what slot 0 holds after a completed request, and saves it unless the request is read-only. */
    private async keepSnapshot(baseUrl: string, name: string | undefined, config: SnapshotOptions): Promise<void> {
        if (name === undefined) return;
        // No await between the abort check and the record: the request pool lets the next
        // generation start as soon as the caller aborts, and a record set after that would skip its restore.
        if (config.signal?.aborted) return;
        LlamaCppProvider.slotHolds.set(baseUrl, name);
        if (config.cachedContentReadOnly === true) return;
        await this.slotSnapshot('save', baseUrl, name, config.signal);
    }

    /** POSTs a slot 0 restore or save. Never throws: a failure or timeout warns and reports 'failed',
     *  the caller's abort only reports it, and a 501 marks the server as having no snapshots. */
    private async slotSnapshot(
        action: 'save' | 'restore',
        baseUrl: string,
        filename: string,
        signal?: AbortSignal
    ): Promise<'ok' | 'failed' | 'unsupported'> {
        const timeoutMs = LlamaCppProvider.SLOT_SNAPSHOT_TIMEOUT_MS;
        try {
            const res = await this.fetchWithTimeout(`${baseUrl}/slots/${LLAMA_SLOT_ID}?action=${action}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename })
            }, {
                timeoutMs,
                signal,
                onTimeoutError: () => new Error(`Slot ${action} timed out after ${timeoutMs}ms`)
            });
            if (res.ok) return 'ok';
            if (res.status === 501) {
                LlamaCppProvider.slotSnapshotsUnsupported.add(baseUrl);
                console.warn(`[LlamaCpp] ${baseUrl} answered 501 to a slot ${action}: llama-server was started without --slot-save-path, so slot snapshots are off for this server.`);
                return 'unsupported';
            }
            const reason = await res.text().catch(() => '');
            console.warn(`[LlamaCpp] Slot ${action} of ${filename} failed (${res.status})${reason ? `: ${reason}` : ''}`);
            return 'failed';
        } catch (e) {
            if (!signal?.aborted) console.warn(`[LlamaCpp] Slot ${action} of ${filename} failed:`, e);
            return 'failed';
        }
    }

    async countTokens(providerConfig: LLMProviderConfig, _modelId: string, contents: LLMContent[]): Promise<number> {
        const baseUrl = extractConfig(providerConfig).baseUrl;
        const text = contents.flatMap(c => c.parts).map(p => p.text || '').join('\n');
        if (!text) return 0;

        let burst = LlamaCppProvider.countTokenBursts.get(baseUrl);
        if (!burst) {
            burst = { ac: new AbortController(), tail: Promise.resolve() };
            LlamaCppProvider.countTokenBursts.set(baseUrl, burst);
        }
        const ac = burst.ac;
        const prior = burst.tail;

        const task = (async () => {
            // A prior failure on the same server must not poison this call's
            // chain order — swallow but still await so we run sequentially.
            // (The aborted-signal check below is the actual fail-fast path.)
            try { await prior; } catch { /* swallow */ }
            return this.tokenizeOnce(baseUrl, text, ac);
        })();
        burst.tail = task;

        // Drop the burst when the chain naturally drains. Only the actual
        // last task settling (no peer chained after us) clears the map, so
        // the next caller gets a fresh AC and can recover if the server is
        // back. If a peer is already chained, leave the entry alone.
        const dropBurst = () => {
            const current = LlamaCppProvider.countTokenBursts.get(baseUrl);
            if (current && current.tail === task) {
                LlamaCppProvider.countTokenBursts.delete(baseUrl);
            }
        };
        // Not finally(): it passes a failure on to a second promise that nobody handles.
        task.then(dropBurst, dropBurst);
        return task;
    }

    private async tokenizeOnce(baseUrl: string, text: string, ac: AbortController): Promise<number> {
        let lastError: any;
        for (let attempt = 1; attempt <= 2; attempt++) {
            // Fail-fast: if a peer earlier in the burst already aborted (e.g.
            // hit the 10s timeout against a hung server), skip the fetch.
            // Record the abort reason as lastError and `break` so the loop
            // exits naturally — that routes us through the bottom
            // console.error + throw path, keeping all tokenize failures
            // (timeout, 4xx, peer-aborted) visible in the console.
            if (ac.signal.aborted) {
                lastError = ac.signal.reason ?? lastError ?? new Error('Tokenize aborted');
                break;
            }
            try {
                // Pass the burst-shared `ac` so the helper's timeout abort
                // cascades to every peer chained behind us.
                const response = await this.fetchWithTimeout(`${baseUrl}/tokenize`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: text })
                }, {
                    timeoutMs: LlamaCppProvider.TOKENIZE_TIMEOUT_MS,
                    ac,
                    onTimeoutError: () => new Error(`Tokenize timed out after ${LlamaCppProvider.TOKENIZE_TIMEOUT_MS}ms`)
                });
                if (response.ok) {
                    const data = await response.json();
                    if (!Array.isArray(data.tokens)) throw new Error('Tokenize answered with no token list');
                    return data.tokens.length;
                }
                const errorBody = await response.text();
                lastError = new Error(`Tokenize failed (${response.status}): ${errorBody}`);
            } catch (e) {
                lastError = e;
            }

            // Skip the backoff sleep when the burst was aborted — no point
            // waiting 500ms only to immediately throw at the top of the next
            // iteration's aborted check.
            if (attempt < 2 && !ac.signal.aborted) {
                await new Promise(resolve => setTimeout(resolve, 500));
            }
        }

        console.error('LlamaCpp Tokenize Error:', lastError);
        // We throw instead of fallback to ensure NIAH tests don't continue with wrong density
        throw lastError || new Error('Tokenize failed');
    }

    // =========================================================================
    // Context caching maps onto llama.cpp slot snapshots:
    //   - One snapshot file per (server, model), named by deriveSlotFilename and
    //     overwritten in place by every save.
    //   - A side line (cacheLane) gets its own file, derived from
    //     (server, model, lane): one file per line, apart from the main one.
    //   - Restore and save happen only inside a generateContentStream or
    //     getNextTokenCandidates request that carries cachedContentName or cacheLane:
    //     slot 0 is restored when slotHolds names another snapshot, and saved after
    //     the response has been read to its end.
    //   - A read-only request (cachedContentReadOnly) restores its snapshot but
    //     does not save it.
    //   - createCache, getCache, deleteCache and deleteAllCaches stay offline and
    //     only clear slotHolds, so the next generation restores its snapshot.
    //   - llama-server has no API to delete a snapshot file.
    // =========================================================================

    private deriveSlotFilename(baseUrl: string, modelId: string, lane?: string): string {
        const raw = lane === undefined ? `${baseUrl}|${modelId}` : `${baseUrl}|${modelId}|lane:${lane}`;
        let hash = 0;
        for (let i = 0; i < raw.length; i++) {
            hash = ((hash << 5) - hash) + raw.charCodeAt(i);
            hash |= 0;
        }
        return `cache_${Math.abs(hash).toString(36)}.bin`;
    }

    private farFutureExpire(): number {
        return Date.now() + 365 * 24 * 3600 * 1000;
    }

    async createCache(
        config: LLMProviderConfig,
        modelId: string,
        _systemInstruction: string,
        _contents: LLMContent[],
        _ttlSeconds: number
    ): Promise<LLMCacheInfo | null> {
        const { baseUrl } = extractConfig(config);
        const filename = this.deriveSlotFilename(baseUrl, modelId);
        LlamaCppProvider.slotHolds.delete(baseUrl);
        return {
            name: filename,
            displayName: filename,
            model: modelId,
            createTime: Date.now(),
            expireTime: this.farFutureExpire(),
            usageMetadata: { totalTokenCount: 0 }
        };
    }

    async getCache(config: LLMProviderConfig, name: string): Promise<LLMCacheInfo | null> {
        const { baseUrl, modelId } = extractConfig(config);
        LlamaCppProvider.slotHolds.delete(baseUrl);
        return {
            name,
            displayName: name,
            model: modelId,
            createTime: undefined,
            expireTime: this.farFutureExpire(),
            usageMetadata: undefined
        };
    }

    async updateCacheTTL(
        _config: LLMProviderConfig,
        name: string,
        _ttlSeconds: number
    ): Promise<LLMCacheInfo | null> {
        return {
            name,
            displayName: name,
            model: extractConfig(_config).modelId,
            createTime: undefined,
            expireTime: this.farFutureExpire(),
            usageMetadata: undefined
        };
    }

    async deleteCache(config: LLMProviderConfig, _name: string): Promise<void> {
        const { baseUrl } = extractConfig(config);
        LlamaCppProvider.slotHolds.delete(baseUrl);
    }

    async deleteAllCaches(config: LLMProviderConfig): Promise<number> {
        const { baseUrl } = extractConfig(config);
        LlamaCppProvider.slotHolds.delete(baseUrl);
        return 0;
    }

    /**
     * Wraps `fetch` with an abort-on-timeout timer, shared by the /props,
     * /tokenize and slot snapshot requests against a possibly hung llama-server.
     *
     * Abort sources:
     *   - The timer aborts `ac`: a fresh AbortController, or the one passed in
     *     (tokenizeOnce's burst-shared controller, whose abort reaches every
     *     chained peer through their `signal.aborted` checks).
     *   - `signal` (the generation's stop signal) aborts `ac` too, at once when
     *     it is already aborted on entry.
     *
     * `onTimeoutError` picks the abort reason so log lines / thrown errors
     * stay endpoint-specific.
     *
     * The timer and the `signal` link end as soon as `fetch` resolves (or
     * rejects): they cover the connection and headers, not the body read,
     * which is small JSON or empty here.
     */
    private async fetchWithTimeout(
        url: string,
        init: RequestInit,
        opts: { timeoutMs: number; ac?: AbortController; signal?: AbortSignal; onTimeoutError?: () => Error }
    ): Promise<Response> {
        const ac = opts.ac ?? new AbortController();
        const { signal } = opts;
        const onAbort = () => ac.abort(signal?.reason);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(
            () => ac.abort(opts.onTimeoutError?.() ?? new Error(`Fetch timed out after ${opts.timeoutMs}ms`)),
            opts.timeoutMs
        );
        try {
            return await fetch(url, { ...init, signal: ac.signal });
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        }
    }
}
