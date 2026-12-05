import { 
    GoogleGenAI, 
    ThinkingLevel, 
    Content, 
    Part, 
    CachedContent, 
    CreateCachedContentParameters, 
    CreateCachedContentConfig, 
    GenerateContentParameters, 
    GenerateContentConfig,
    ThinkingConfig,
    Tool,
    HarmCategory, 
    HarmBlockThreshold, 
    Schema 
} from '@google/genai';
import {
    LLMProvider,
    LLMProviderCapabilities,
    LLMProviderConfig,
    LLMContent,
    LLMPart,
    LLMFunctionDeclaration,
    LLMGenerateConfig,
    LLMStreamChunk,
    LLMModelDefinition,
    LLMCacheInfo
} from '@hcs/llm-core';
import { EmptyEnumRestorer, restoreEmptyEnumArgs, restoreEmptyEnums, rewriteEmptyEnums, rewriteToolParameters } from './empty-enum.js';

const GEMINI_4_HYDROGEN_ID = 'gemini-4-hydrogen';
const GEMINI_3_FLASH_PREVIEW_ID = 'gemini-3-flash-preview';

export const DEFAULT_GEMINI_MODEL_ID = GEMINI_4_HYDROGEN_ID;

interface GeminiModelDefinition extends LLMModelDefinition {
    /** Whether the model accepts a cache from `caches.create`. */
    explicitCache: boolean;
}

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
type GeminiThinkingLevel = typeof THINKING_LEVELS[number];

const SDK_THINKING_LEVELS: Record<GeminiThinkingLevel, ThinkingLevel> = {
    minimal: ThinkingLevel.MINIMAL,
    low: ThinkingLevel.LOW,
    medium: ThinkingLevel.MEDIUM,
    high: ThinkingLevel.HIGH,
    xhigh: ThinkingLevel.XHIGH
};

const PREVIEW_SUFFIX = /-preview(?:-\d{2}-\d{4})?$/;

function thinkingLevelRank(level: string): number {
    return (THINKING_LEVELS as readonly string[]).indexOf(level);
}

function parseThinkingLevel(value: unknown): GeminiThinkingLevel | undefined {
    if (typeof value !== 'string') return undefined;
    return THINKING_LEVELS[thinkingLevelRank(value.toLowerCase())];
}

/** The allowed level closest to `requested`; at equal distance the lower level wins. */
function nearestAllowedLevel(requested: GeminiThinkingLevel, allowed: readonly string[]): GeminiThinkingLevel | undefined {
    const target = thinkingLevelRank(requested);
    let best = -1;
    for (const rank of allowed.map(thinkingLevelRank)) {
        if (rank < 0) continue;
        const distance = Math.abs(rank - target);
        const bestDistance = Math.abs(best - target);
        if (best < 0 || distance < bestDistance || (distance === bestDistance && rank < best)) best = rank;
    }
    return THINKING_LEVELS[best];
}

function thinkingLevelRange(from: GeminiThinkingLevel, to: GeminiThinkingLevel): string[] {
    return THINKING_LEVELS.slice(thinkingLevelRank(from), thinkingLevelRank(to) + 1);
}

export class GeminiProvider implements LLMProvider {
    readonly providerName = 'gemini';
    settingsComponentId = 'gemini-settings';

    private readonly defaultTools: Tool[] = [];

    private toGeminiContent(content: LLMContent): Content {
        return {
            role: content.role === 'system' ? 'user' : content.role,
            parts: content.parts.map(p => this.toGeminiPart(p))
        };
    }

    private toGeminiPart(part: LLMPart): Part {
        const result: Part & { thought?: boolean; thoughtSignature?: string } = {};
        if (part.text !== undefined) result.text = part.text;
        if (part.thought) result.thought = part.thought;
        if (part.thoughtSignature) result.thoughtSignature = part.thoughtSignature;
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
        return result as Part;
    }

    getCapabilities(config?: LLMProviderConfig): LLMProviderCapabilities {
        // All Gemini models support native function calling.
        return {
            supportsContextCaching: config ? this.hasExplicitCache(this.getModelId(config)) : true,
            supportsThinking: true,
            supportsStructuredOutput: true,
            isLocalProvider: false,
            supportsSpeedMetrics: false,
            cacheBakesContent: true,
            supportsNativeToolCalls: true,
            supportsParallelToolCalls: true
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
                // Routed to gemini-3.5-flash-lite from 2026-12-01; until then the endpoint rejects thinkingLevel for this id.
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

    /** An unset or unknown stored level is the model's first allowed level, or no budget for a budget model; another level becomes the nearest allowed one. */
    private thinkingConfig(model: LLMModelDefinition, storedLevel: unknown): ThinkingConfig {
        const requested = parseThinkingLevel(storedLevel);
        const budgets = model.thinkingBudgetLevelMapping;
        if (budgets) {
            const level = requested && nearestAllowedLevel(requested, Object.keys(budgets));
            return level ? { includeThoughts: true, thinkingBudget: budgets[level] } : { includeThoughts: true };
        }
        const allowed = model.allowedThinkingLevels ?? [];
        const level = requested ? nearestAllowedLevel(requested, allowed) : parseThinkingLevel(allowed[0]);
        const thinkingLevel = level && SDK_THINKING_LEVELS[level];
        return thinkingLevel ? { includeThoughts: true, thinkingLevel } : { includeThoughts: true };
    }

    getDefaultModelId(): string {
        return DEFAULT_GEMINI_MODEL_ID;
    }

    private getClient(config: LLMProviderConfig): GoogleGenAI {
        if (!config.apiKey) throw new Error('Gemini API key is required');
        // The SDK defaults to v1, which serves no context caching.
        return new GoogleGenAI({ apiKey: config.apiKey, httpOptions: { apiVersion: 'v1beta' } });
    }

    private getModelId(config: LLMProviderConfig): string {
        return config.modelId || DEFAULT_GEMINI_MODEL_ID;
    }

    isConfigured(config: LLMProviderConfig): boolean {
        return !!(config.apiKey && config.apiKey.trim());
    }

    async *generateContentStream(
        config: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        genConfig: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        // Gemini rejects an empty enum value, so it is sent as a stand-in and turned back into "" on the way out.
        const { responseSchema, tools } = genConfig;
        const schemaRewrite = responseSchema ? rewriteEmptyEnums(responseSchema) : undefined;
        const toolsRewrite = tools ? rewriteToolParameters(tools) : undefined;
        let chunks = this.streamChunks(config, contents, systemInstruction, {
            ...genConfig,
            responseSchema: schemaRewrite?.schema,
            tools: toolsRewrite?.tools
        });
        if (responseSchema && schemaRewrite?.plan) chunks = restoreEmptyEnums(chunks, new EmptyEnumRestorer(responseSchema, schemaRewrite.plan));
        if (toolsRewrite?.plans.size) chunks = restoreEmptyEnumArgs(chunks, toolsRewrite.plans);
        yield* chunks;
    }

    private async *streamChunks(
        config: LLMProviderConfig,
        contents: LLMContent[],
        systemInstruction: string,
        genConfig: LLMGenerateConfig
    ): AsyncGenerator<LLMStreamChunk> {
        // The SDK still calls fetch with an already-aborted signal, so the signal's reason is thrown here before any request is built.
        genConfig.signal?.throwIfAborted();

        const geminiContents = contents.map(c => this.toGeminiContent(c));
        try {
            const stream = await this.sendMessageStream(config, geminiContents, systemInstruction, genConfig);

            for await (const chunk of stream) {
                genConfig.signal?.throwIfAborted();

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
        } catch (e) {
            // The SDK wraps an abort before the response headers into a plain Error ("exception ... sending request"), so the signal, not the caught error, identifies a cancellation; the caller gets the signal's reason either way.
            genConfig.signal?.throwIfAborted();
            throw e;
        }
    }

    getPreview(contents: LLMContent[]): LLMContent[] {
        return contents.map(content => ({
            ...content,
            parts: content.parts.map(part => {
                const newPart = { ...part };
                delete newPart.thoughtSignature;
                return newPart;
            })
        }));
    }

    async sendMessageStream(
        providerConfig: LLMProviderConfig,
        contents: Content[],
        systemInstruction: string,
        config: LLMGenerateConfig = {}
    ) {
        const client = this.getClient(providerConfig);
        const lastModelId = this.getModelId(providerConfig);
        const cachedContentName = config.cachedContentName;
        const responseSchema = config.responseSchema as Schema;

        const currentModel = (await this.getAvailableModels(providerConfig)).find(m => m.id === lastModelId);

        const modelVersionMatch = lastModelId.match(/gemini-(\d+\.?\d*)/);
        const version = modelVersionMatch ? parseFloat(modelVersionMatch[1]) : 3.0;
        const isLegacyModel = version < 2.5;

        const generationConfig: GenerateContentConfig = {
            safetySettings: [
                { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
                { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
                { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
                { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
                { category: HarmCategory.HARM_CATEGORY_CIVIC_INTEGRITY, threshold: HarmBlockThreshold.BLOCK_NONE }
            ]
        };

        const maxOutputTokens = config.maxOutputTokens || providerConfig.maxOutputTokens;
        const temperature = config.temperature !== undefined ? config.temperature : providerConfig.temperature;
        const topP = providerConfig.additionalSettings?.['topP'];
        const topK = providerConfig.additionalSettings?.['topK'];
        const presencePenalty = config.presence_penalty !== undefined ? config.presence_penalty : providerConfig.presence_penalty;
        const frequencyPenalty = config.frequency_penalty !== undefined ? config.frequency_penalty : providerConfig.frequency_penalty;

        if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens;
        if (temperature !== undefined) generationConfig.temperature = temperature as number;
        if (topP !== undefined) generationConfig.topP = topP as number;
        if (topK !== undefined) generationConfig.topK = topK as number;
        if (presencePenalty !== undefined) generationConfig.presencePenalty = presencePenalty as number;

        if (frequencyPenalty !== undefined) {
            generationConfig.frequencyPenalty = frequencyPenalty as number;
        } else if (isLegacyModel) {
            generationConfig.frequencyPenalty = 0.2;
        }

        if (currentModel?.supportsThinking) {
            generationConfig.thinkingConfig = this.thinkingConfig(currentModel, providerConfig.additionalSettings?.['thinkingLevel']);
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
        if (responseSchema) generationConfig.responseSchema = responseSchema;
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
        let client;
        try { client = this.getClient(config); } catch { return 0; }
        const geminiContents = contents.map(c => this.toGeminiContent(c));
        try {
            const response = await client.models.countTokens({ model, contents: geminiContents });
            return response.totalTokens || 0;
        } catch (e) {
            console.warn('Failed to count tokens:', e);
            return 0;
        }
    }

    async createCache(config: LLMProviderConfig, modelId: string, systemInstruction: string, contents: LLMContent[], ttlSeconds: number): Promise<LLMCacheInfo | null> {
        if (!this.hasExplicitCache(modelId)) return null;
        let client;
        try { client = this.getClient(config); } catch { return null; }
        const geminiContents = contents.map(c => this.toGeminiContent(c));
        try {
            const params: CreateCachedContentParameters = {
                model: modelId,
                config: {
                    contents: geminiContents,
                    systemInstruction: { parts: [{ text: systemInstruction }] },
                    tools: this.defaultTools,
                    ttl: ttlSeconds + ' s'
                }
            };
            const cache = await client.caches.create(params);
            return {
                name: cache.name || '',
                displayName: cache.displayName || undefined,
                model: cache.model || '',
                createTime: cache.createTime ? new Date(cache.createTime).getTime() : undefined,
                expireTime: cache.expireTime ? new Date(cache.expireTime).getTime() : undefined,
                usageMetadata: cache.usageMetadata ? { totalTokenCount: cache.usageMetadata.totalTokenCount || 0 } : undefined
            };
        } catch (e) {
            console.warn('Cache creation failed:', e);
            return null;
        }
    }

    async getCache(config: LLMProviderConfig, name: string): Promise<LLMCacheInfo | null> {
        let client;
        try { client = this.getClient(config); } catch { return null; }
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
        try { client = this.getClient(config); } catch { return null; }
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
        try { client = this.getClient(config); } catch { return; }
        try { await client.caches.delete({ name }); } catch (e) {}
    }

    async deleteAllCaches(config: LLMProviderConfig): Promise<number> {
        let client;
        try { client = this.getClient(config); } catch { return 0; }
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
