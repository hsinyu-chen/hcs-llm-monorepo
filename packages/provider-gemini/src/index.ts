import type {
    GoogleGenAI,
    Content,
    Part,
    CreateCachedContentParameters,
    GenerateContentParameters,
    GenerateContentConfig,
    ThinkingConfig,
    Tool,
    Schema
} from '@google/genai';
import {
    LLMProvider,
    LLMProviderCapabilities,
    LLMProviderConfig,
    LLMProbeResult,
    LLMRefusalError,
    LLMContent,
    LLMPart,
    LLMFunctionDeclaration,
    LLMGenerateConfig,
    LLMStreamChunk,
    LLMModelDefinition,
    LLMCacheInfo,
    assertImagesSendable,
    editText,
    toolCallCapabilities,
    nearestLevel,
    untilAborted,
    withoutThoughtSignatures
} from '@hcs/llm-core';
import { EmptyEnumRestorer, restoreEmptyEnumArgs, rewriteEmptyEnums, rewriteToolParameters } from './empty-enum.js';
import { probeModels } from './probe.js';
import { isSchemaTooLarge, schemaMessage } from './schema-text.js';

const GEMINI_4_HYDROGEN_ID = 'gemini-4-hydrogen';
const GEMINI_3_FLASH_PREVIEW_ID = 'gemini-3-flash-preview';

export const DEFAULT_GEMINI_MODEL_ID = GEMINI_4_HYDROGEN_ID;

interface GeminiModelDefinition extends LLMModelDefinition {
    /** Whether the model accepts a cache from `caches.create`. */
    explicitCache: boolean;
}

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type GeminiThinkingLevel = typeof THINKING_LEVELS[number];

/** Not the lowest level: with `minimal` a model mostly answers without thinking. */
const DEFAULT_THINKING_LEVEL: GeminiThinkingLevel = 'low';

type GeminiSdk = typeof import('./sdk.js');

/**
 * Loads the SDK, or rejects with the reason of `signal` as soon as it is aborted: the download can take long or hang,
 * and the SDK would still call fetch with an aborted signal.
 */
function loadSdk(signal?: AbortSignal): Promise<GeminiSdk> {
    return untilAborted(() => import('./sdk.js'), signal);
}

/** Only the API's `responseJsonSchema` field knows these keywords. It takes an empty enum value as it is. */
function hasDefinitions(schema: object): boolean {
    return /"\$(?:defs|ref)":/.test(JSON.stringify(schema));
}

const PREVIEW_SUFFIX = /-preview(?:-\d{2}-\d{4})?$/;

function parseThinkingLevel(value: unknown): GeminiThinkingLevel | undefined {
    if (typeof value !== 'string') return undefined;
    return THINKING_LEVELS.find(level => level === value.toLowerCase());
}

/**
 * The thinking level the profile sends to `model`, for a budget model the one its budget stands for: the stored level,
 * or low when none or an unknown one is stored, as the nearest the model allows. Undefined for a model without levels,
 * which is sent none.
 */
export function resolveGeminiThinkingLevel(config: LLMProviderConfig, model: LLMModelDefinition | undefined): GeminiThinkingLevel | undefined {
    const budgets = model?.thinkingBudgetLevelMapping;
    const allowed = budgets ? Object.keys(budgets) : model?.allowedThinkingLevels ?? [];
    return nearestLevel(THINKING_LEVELS, parseThinkingLevel(config.additionalSettings?.['thinkingLevel']) ?? DEFAULT_THINKING_LEVEL, allowed);
}

function thinkingLevelRange(from: GeminiThinkingLevel, to: GeminiThinkingLevel): string[] {
    return THINKING_LEVELS.slice(THINKING_LEVELS.indexOf(from), THINKING_LEVELS.indexOf(to) + 1);
}

export class GeminiProvider implements LLMProvider {
    readonly providerName = 'gemini';
    settingsComponentId = 'gemini-settings';

    private readonly defaultTools: Tool[] = [];
    /** Model id and schema of the requests the API refused to enforce. */
    private readonly tooLargeSchemas = new Set<string>();

    private toGeminiContents(contents: LLMContent[]): Content[] {
        assertImagesSendable(contents);
        return contents.map(({ role, parts }) => ({
            role: role === 'system' ? 'user' : role,
            parts: parts.map(p => this.toGeminiPart(p))
        }));
    }

    private toGeminiPart(part: LLMPart): Part {
        const result: Part & { thought?: boolean; thoughtSignature?: string } = {};
        if (part.text !== undefined) result.text = part.text;
        if (part.thought) result.thought = part.thought;
        // Gemini's own signatures are bare base64; another provider's carry its `name:` prefix and Gemini rejects them.
        if (part.thoughtSignature && !part.thoughtSignature.includes(':')) result.thoughtSignature = part.thoughtSignature;
        if (part.functionCall) {
            result.functionCall = {
                name: part.functionCall.name,
                args: part.functionCall.args
            };
        }
        if (part.functionResponse) {
            result.functionResponse = {
                name: part.functionResponse.name,
                response: part.functionResponse.response
            };
        }
        if (part.image) result.inlineData = { mimeType: part.image.mimeType, data: part.image.data };
        return result as Part;
    }

    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities {
        const modelId = this.getModelId(config ?? {});
        return {
            supportsContextCaching: config ? this.hasExplicitCache(this.getModelId(config)) : true,
            supportsThinking: true,
            supportsStructuredOutput: true,
            isLocalProvider: false,
            supportsSpeedMetrics: false,
            cacheBakesContent: true,
            // Every listed model takes images.
            ...(this.listModels(modelId).some(m => m.id === modelId) ? { supportsImageInput: true } : {}),
            ...toolCallCapabilities(config, true)
        };
    }

    private buildToolsParam(tools: LLMFunctionDeclaration[] | undefined): Tool[] {
        if (!tools || tools.length === 0) return this.defaultTools;
        return [{
            functionDeclarations: tools.map(t => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters as Schema
            }))
        }];
    }

    getAvailableModels(config: LLMProviderConfig): LLMModelDefinition[] | Promise<LLMModelDefinition[]> {
        return this.listModels(config.modelId);
    }

    /** An unlisted model is assumed to take an explicit cache. */
    private hasExplicitCache(modelId: string): boolean {
        return this.listModels(modelId).find(m => m.id === modelId)?.explicitCache ?? true;
    }

    /** Newest generation first; within one, Flash, Pro, then Flash-Lite, and a stable id before its preview. */
    private listModels(modelId: string | undefined): GeminiModelDefinition[] {
        const contextSize = 1_048_576;
        const flashRates = () => ({
            input: 1.50,
            output: 7.50,
            cached: 0.15,
            cacheStorage: 1.00
        });
        const flashLite35: GeminiModelDefinition = {
            id: 'gemini-3.5-flash-lite',
            name: 'Gemini 3.5 Flash-Lite',
            contextSize,
            supportsThinking: true,
            explicitCache: true,
            allowedThinkingLevels: thinkingLevelRange('minimal', 'high'),
            getRates: () => ({
                input: 0.30,
                output: 2.50,
                cached: 0.03,
                cacheStorage: 1.00
            })
        };
        const flashLite31: GeminiModelDefinition = {
            id: 'gemini-3.1-flash-lite',
            name: 'Gemini 3.1 Flash-Lite',
            contextSize,
            supportsThinking: true,
            explicitCache: true,
            allowedThinkingLevels: thinkingLevelRange('minimal', 'high'),
            getRates: () => ({
                input: 0.25,
                output: 1.50,
                cached: 0.025,
                cacheStorage: 1.00
            })
        };
        const budgets25 = {
            minimal: 1024,
            low: 4096,
            medium: 12288,
            high: 24576
        };
        const models: GeminiModelDefinition[] = [
            {
                id: GEMINI_4_HYDROGEN_ID,
                name: 'Gemini 4 Hydrogen',
                contextSize,
                supportsThinking: true,
                explicitCache: false,
                allowedThinkingLevels: thinkingLevelRange('low', 'xhigh'),
                getRates: () => ({
                    input: 1.50,
                    output: 7.50,
                    cached: 0.075
                })
            },
            {
                id: 'gemini-4-neon',
                name: 'Gemini 4 Neon',
                contextSize,
                supportsThinking: true,
                explicitCache: false,
                allowedThinkingLevels: thinkingLevelRange('low', 'xhigh'),
                getRates: () => ({
                    input: 3.00,
                    output: 15.00,
                    cached: 0.15
                })
            },
            {
                id: 'gemini-4-carbon',
                name: 'Gemini 4 Carbon',
                contextSize,
                supportsThinking: true,
                explicitCache: false,
                allowedThinkingLevels: thinkingLevelRange('low', 'high'),
                getRates: () => ({
                    input: 4.00,
                    output: 20.00,
                    cached: 0.20
                })
            },
            {
                id: 'gemini-3.8-flash',
                name: 'Gemini 3.8 Flash',
                contextSize,
                supportsThinking: true,
                explicitCache: true,
                allowedThinkingLevels: thinkingLevelRange('low', 'high'),
                getRates: flashRates
            },
            {
                id: 'gemini-3.6-flash',
                name: 'Gemini 3.6 Flash',
                contextSize,
                supportsThinking: true,
                explicitCache: true,
                allowedThinkingLevels: thinkingLevelRange('minimal', 'high'),
                getRates: flashRates
            },
            flashLite35,
            {
                id: 'gemini-3.1-pro-preview',
                name: 'Gemini 3.1 Pro Preview',
                contextSize,
                supportsThinking: true,
                explicitCache: true,
                allowedThinkingLevels: thinkingLevelRange('low', 'high'),
                getRates: (prompt = 0) => {
                    const isLong = prompt > 200000;
                    return {
                        input: isLong ? 4.00 : 2.00,
                        output: isLong ? 18.00 : 12.00,
                        cached: isLong ? 0.40 : 0.20,
                        cacheStorage: 4.50
                    };
                }
            },
            flashLite31,
            { ...flashLite31, id: 'gemini-3.1-flash-lite-preview', name: 'Gemini 3.1 Flash Lite Preview' },
            {
                id: GEMINI_3_FLASH_PREVIEW_ID,
                name: 'Gemini 3 Flash Preview',
                contextSize,
                supportsThinking: true,
                explicitCache: true,
                allowedThinkingLevels: thinkingLevelRange('minimal', 'high'),
                getRates: () => ({
                    input: 0.50,
                    output: 3.00,
                    cached: 0.05,
                    cacheStorage: 1.00
                })
            },
            {
                // The API answers this id with gemini-3.5-flash-lite, which takes the budgets too.
                id: 'gemini-2.5-flash',
                name: 'Gemini 2.5 Flash (routed to Gemini 3.5 Flash-Lite)',
                contextSize,
                supportsThinking: true,
                explicitCache: true,
                thinkingBudgetLevelMapping: budgets25,
                getRates: flashLite35.getRates
            },
            {
                id: 'gemini-2.5-flash-lite',
                name: 'Gemini 2.5 Flash-Lite',
                contextSize,
                supportsThinking: true,
                explicitCache: true,
                thinkingBudgetLevelMapping: budgets25,
                getRates: () => ({
                    input: 0.10,
                    output: 0.40,
                    cached: 0.01,
                    cacheStorage: 1.00
                })
            }
        ];
        const alias = this.previewAlias(modelId, models);
        return alias ? [...models, alias] : models;
    }

    /** A stored preview id that is not listed but whose stable id is gets the stable definition under the stored id, which is what is sent. */
    private previewAlias(modelId: string | undefined, models: GeminiModelDefinition[]): GeminiModelDefinition | undefined {
        if (!modelId || models.some(m => m.id === modelId)) return undefined;
        const stable = models.find(m => m.id === modelId.replace(PREVIEW_SUFFIX, ''));
        return stable && { ...stable, id: modelId, name: modelId };
    }

    private thinkingConfig(sdk: GeminiSdk, config: LLMProviderConfig, model: LLMModelDefinition): ThinkingConfig {
        const level = resolveGeminiThinkingLevel(config, model);
        if (!level) return { includeThoughts: true };
        const budgets = model.thinkingBudgetLevelMapping;
        return { includeThoughts: true, ...(budgets ? { thinkingBudget: budgets[level] } : { thinkingLevel: sdk.SDK_THINKING_LEVELS[level] }) };
    }

    getDefaultModelId(): string {
        return DEFAULT_GEMINI_MODEL_ID;
    }

    private async getClient(config: LLMProviderConfig, signal?: AbortSignal): Promise<GoogleGenAI> {
        if (!config.apiKey) throw new Error('Gemini API key is required');
        return (await loadSdk(signal)).createClient(config.apiKey);
    }

    private getModelId(config: LLMProviderConfig): string {
        return config.modelId || DEFAULT_GEMINI_MODEL_ID;
    }

    isConfigured(config: LLMProviderConfig): boolean {
        return !!(config.apiKey && config.apiKey.trim());
    }

    /** Whether the key exists, and which models it can use. The answer says nothing of the project's tier or billing, so a generation can still be refused. */
    async probe(config: LLMProviderConfig, opts: { signal?: AbortSignal } = {}): Promise<LLMProbeResult> {
        return probeModels(config.apiKey, this.listModels(config.modelId).map(m => m.id), opts.signal);
    }

    async *generateContentStream(
        config: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        genConfig: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        // `responseSchema` of the API rejects an empty enum value, so it is sent as a stand-in and turned back into "" on the way out.
        const { responseSchema, tools } = genConfig;
        const schemaRewrite = responseSchema && !hasDefinitions(responseSchema) ? rewriteEmptyEnums(responseSchema) : undefined;
        const toolsRewrite = tools ? rewriteToolParameters(tools) : undefined;
        let chunks = this.streamChunks(config, contents, systemInstruction, {
            ...genConfig,
            responseSchema: schemaRewrite?.schema ?? responseSchema,
            tools: toolsRewrite?.tools
        });
        if (responseSchema && schemaRewrite?.plan) chunks = editText(chunks, new EmptyEnumRestorer(responseSchema, schemaRewrite.plan));
        if (toolsRewrite?.plans.size) chunks = restoreEmptyEnumArgs(chunks, toolsRewrite.plans);
        yield* chunks;
    }

    private async *streamChunks(
        config: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        genConfig: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        const geminiContents = this.toGeminiContents(contents);
        try {
            const stream = await this.openStream(config, geminiContents, systemInstruction, genConfig);

            let blockReason: string | undefined;

            for await (const chunk of stream) {
                genConfig.signal?.throwIfAborted();
                blockReason ??= chunk.promptFeedback?.blockReason;

                const candidate = chunk.candidates?.[0];
                const finishReason = candidate?.finishReason;

                if (candidate?.content?.parts) {
                    for (const part of candidate.content.parts) {
                        const extPart = part as Part & { thought?: boolean; thoughtSignature?: string };
                        const fc = extPart.functionCall;
                        yield {
                            text: extPart.text,
                            thought: extPart.thought,
                            thoughtSignature: extPart.thoughtSignature,
                            functionCall: fc ? {
                                ...(fc.id ? { id: fc.id } : {}),
                                name: fc.name ?? '',
                                args: (fc.args ?? {}) as Record<string, unknown>
                            } : undefined,
                            finishReason,
                            usageMetadata: chunk.usageMetadata ? {
                                prompt: chunk.usageMetadata.promptTokenCount || 0,
                                candidates: chunk.usageMetadata.candidatesTokenCount || 0,
                                cached: chunk.usageMetadata.cachedContentTokenCount || 0
                            } : undefined
                        };
                    }
                } else if (finishReason) {
                    yield {
                        finishReason,
                        usageMetadata: chunk.usageMetadata ? {
                            prompt: chunk.usageMetadata.promptTokenCount || 0,
                            candidates: chunk.usageMetadata.candidatesTokenCount || 0,
                            cached: chunk.usageMetadata.cachedContentTokenCount || 0
                        } : undefined
                    };
                }
            }
            if (blockReason) throw new LLMRefusalError(`Gemini blocked the request: ${blockReason}`);
        } catch (e) {
            // The SDK wraps an abort before the response headers into a plain Error ("exception ... sending request"), so the signal, not the caught error, identifies a cancellation; the caller gets the signal's reason either way.
            genConfig.signal?.throwIfAborted();
            throw e;
        }
    }

    /** Asks in words for a schema that the API refuses to enforce, from its first refusal on. */
    private async openStream(
        providerConfig: LLMProviderConfig,
        contents: Content[],
        systemInstruction: string,
        config: LLMGenerateConfig
    ) {
        const { responseSchema, tools } = config;
        if (!responseSchema || tools?.length) return this.sendMessageStream(providerConfig, contents, systemInstruction, config);

        const model = this.getModelId(providerConfig);
        const key = `${model} ${JSON.stringify(responseSchema)}`;
        if (!this.tooLargeSchemas.has(key)) {
            try {
                return await this.sendMessageStream(providerConfig, contents, systemInstruction, config);
            } catch (e) {
                if (!isSchemaTooLarge(e)) throw e;
                if (!this.tooLargeSchemas.has(key)) console.warn(`[Gemini] ${model} cannot enforce a response schema of this size, so it is sent as text: the answer can break it.`);
                this.tooLargeSchemas.add(key);
            }
        }
        return this.sendMessageStream(providerConfig, [...contents, schemaMessage(responseSchema)], systemInstruction, {
            ...config,
            responseSchema: undefined,
            responseMimeType: 'application/json'
        });
    }

    getPreview(contents: LLMContent[]): LLMContent[] {
        return withoutThoughtSignatures(contents);
    }

    async sendMessageStream(
        providerConfig: LLMProviderConfig,
        contents: Content[],
        systemInstruction: string,
        config: LLMGenerateConfig = {}
    ) {
        const client = await this.getClient(providerConfig, config.signal);
        const sdk = await loadSdk(config.signal);
        const lastModelId = this.getModelId(providerConfig);
        const cachedContentName = config.cachedContentName;
        const { responseSchema } = config;

        const currentModel = (await this.getAvailableModels(providerConfig)).find(m => m.id === lastModelId);

        const generationConfig: GenerateContentConfig = {
            safetySettings: sdk.SAFETY_SETTINGS
        };

        const maxOutputTokens = config.maxOutputTokens || providerConfig.maxOutputTokens;
        const temperature = config.temperature !== undefined ? config.temperature : providerConfig.temperature;
        const topP = providerConfig.additionalSettings?.['topP'];
        const topK = providerConfig.additionalSettings?.['topK'];

        if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens;
        if (temperature !== undefined) generationConfig.temperature = temperature as number;
        if (topP !== undefined) generationConfig.topP = topP as number;
        if (topK !== undefined) generationConfig.topK = topK as number;
        // Penalties are never sent: every listed model rejects them.

        if (currentModel?.supportsThinking) {
            generationConfig.thinkingConfig = this.thinkingConfig(sdk, providerConfig, currentModel);
        }

        if (systemInstruction && !cachedContentName) {
            generationConfig.systemInstruction = { parts: [{ text: systemInstruction }] };
        }

        if (cachedContentName) {
            generationConfig.cachedContent = cachedContentName;
        } else {
            generationConfig.tools = this.buildToolsParam(config.tools);
        }

        if (responseSchema) generationConfig.responseMimeType = "application/json";
        if (config.responseMimeType && !responseSchema) generationConfig.responseMimeType = config.responseMimeType;
        if (responseSchema && hasDefinitions(responseSchema)) generationConfig.responseJsonSchema = responseSchema;
        else if (responseSchema) generationConfig.responseSchema = responseSchema as Schema;
        if (config.toolConfig && !cachedContentName) generationConfig.toolConfig = config.toolConfig;
        if (config.signal) generationConfig.abortSignal = config.signal;

        const request: GenerateContentParameters = {
            model: lastModelId,
            contents: contents,
            config: generationConfig
        };

        return await client.models.generateContentStream(request);
    }

    async countTokens(config: LLMProviderConfig, model: string, contents: LLMContent[]): Promise<number> {
        // The SDK throws on an empty list.
        if (contents.length === 0) return 0;
        const geminiContents = this.toGeminiContents(contents);
        const client = await this.getClient(config);
        const { totalTokens } = await client.models.countTokens({ model, contents: geminiContents });
        if (totalTokens === undefined) throw new Error('Gemini answered with no token count');
        return totalTokens;
    }

    async createCache(config: LLMProviderConfig, modelId: string, systemInstruction: string, contents: LLMContent[], ttlSeconds: number): Promise<LLMCacheInfo | null> {
        if (!this.hasExplicitCache(modelId)) return null;
        const client = await this.getClient(config);
        const params: CreateCachedContentParameters = {
            model: modelId,
            config: {
                contents: this.toGeminiContents(contents),
                systemInstruction: { parts: [{ text: systemInstruction }] },
                tools: this.defaultTools,
                ttl: ttlSeconds + ' s'
            }
        };
        const cache = await client.caches.create(params);
        if (!cache.name) throw new Error('Gemini answered with no cache name');
        return {
            name: cache.name,
            displayName: cache.displayName || undefined,
            model: cache.model || '',
            createTime: cache.createTime ? new Date(cache.createTime).getTime() : undefined,
            expireTime: cache.expireTime ? new Date(cache.expireTime).getTime() : undefined,
            usageMetadata: cache.usageMetadata ? { totalTokenCount: cache.usageMetadata.totalTokenCount || 0 } : undefined
        };
    }

    async getCache(config: LLMProviderConfig, name: string): Promise<LLMCacheInfo | null> {
        let client;
        try { client = await this.getClient(config); } catch { return null; }
        try {
            const cache = await client.caches.get({ name });
            return {
                name: cache.name || '',
                displayName: cache.displayName || undefined,
                model: cache.model || '',
                createTime: cache.createTime ? new Date(cache.createTime).getTime() : undefined,
                expireTime: cache.expireTime ? new Date(cache.expireTime).getTime() : undefined,
                usageMetadata: cache.usageMetadata ? { totalTokenCount: cache.usageMetadata.totalTokenCount || 0 } : undefined
            };
        } catch (e) { return null; }
    }

    async updateCacheTTL(config: LLMProviderConfig, name: string, ttlSeconds: number): Promise<LLMCacheInfo | null> {
        let client;
        try { client = await this.getClient(config); } catch { return null; }
        try {
            const cache = await client.caches.update({ name, config: { ttl: ttlSeconds + ' s' } });
            return {
                name: cache.name || '',
                displayName: cache.displayName || undefined,
                model: cache.model || '',
                createTime: cache.createTime ? new Date(cache.createTime).getTime() : undefined,
                expireTime: cache.expireTime ? new Date(cache.expireTime).getTime() : undefined,
                usageMetadata: cache.usageMetadata ? { totalTokenCount: cache.usageMetadata.totalTokenCount || 0 } : undefined
            };
        } catch (e) { return null; }
    }

    async deleteCache(config: LLMProviderConfig, name: string): Promise<void> {
        let client;
        try { client = await this.getClient(config); } catch { return; }
        try { await client.caches.delete({ name }); } catch (e) {}
    }

    async deleteAllCaches(config: LLMProviderConfig): Promise<number> {
        let client;
        try { client = await this.getClient(config); } catch { return 0; }
        let count = 0;
        try {
            const list = await client.caches.list();
            for await (const cache of list) {
                if (cache.name) {
                    try {
                        await client.caches.delete({ name: cache.name });
                        count++;
                    } catch (e) {}
                }
            }
        } catch (e) {}
        return count;
    }
}
