import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_OPENAI_RESPONSES_MODEL_ID, OPENAI_REASONING_EFFORTS, OPENAI_RESPONSES_MODEL_PRESETS, OpenAIResponsesProvider
} from '../dist/index.js';
import { generate, providerConfig } from './responses-helpers.mjs';

describe('OpenAIResponsesProvider model list', () => {
    it('lists the four presets with their context sizes and reasoning efforts', () => {
        const models = new OpenAIResponsesProvider().getAvailableModels({});
        assert.deepEqual(models.map(({ id, name, contextSize, allowedThinkingLevels }) => ({ id, name, contextSize, allowedThinkingLevels })), [
            { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', contextSize: 1_050_000, allowedThinkingLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
            { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', contextSize: 1_050_000, allowedThinkingLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
            { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', contextSize: 1_050_000, allowedThinkingLevels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
            { id: 'gpt-6-luna', name: 'GPT-6 Luna', contextSize: 1_050_000, allowedThinkingLevels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }
        ]);
        assert.ok(models.every(m => m.supportsThinking));
        assert.deepEqual(OPENAI_RESPONSES_MODEL_PRESETS.map(p => p.id), models.map(m => m.id));
    });

    it('defaults to gpt-6.2-sol, which is listed', () => {
        assert.equal(DEFAULT_OPENAI_RESPONSES_MODEL_ID, 'gpt-6.2-sol');
        assert.equal(new OpenAIResponsesProvider().getDefaultModelId(), DEFAULT_OPENAI_RESPONSES_MODEL_ID);
        assert.ok(new OpenAIResponsesProvider().getAvailableModels({}).some(m => m.id === DEFAULT_OPENAI_RESPONSES_MODEL_ID));
    });

    it('rates a preset at its list price, and the whole request at the long-context price past 272K prompt tokens', () => {
        const sol = new OpenAIResponsesProvider().getAvailableModels({ inputPrice: 99 }).find(m => m.id === 'gpt-6.2-sol');
        assert.deepEqual(sol.getRates(), { input: 2.00, cached: 0.10, output: 10.00 });
        assert.deepEqual(sol.getRates(272_000), { input: 2.00, cached: 0.10, output: 10.00 });
        assert.deepEqual(sol.getRates(272_001), { input: 4.00, cached: 0.20, output: 15.00 });
    });

    it('adds a custom entry for a stored id that is not listed, rated at the profile prices and without reasoning efforts', () => {
        const models = new OpenAIResponsesProvider().getAvailableModels({ modelId: 'gpt-7-preview', inputPrice: 1, cacheInputPrice: 0.5, outputPrice: 2 });
        assert.equal(models.length, OPENAI_RESPONSES_MODEL_PRESETS.length + 1);
        const custom = models.at(-1);
        assert.deepEqual({ id: custom.id, name: custom.name }, { id: 'gpt-7-preview', name: 'Custom: gpt-7-preview' });
        assert.equal(custom.allowedThinkingLevels, undefined);
        assert.deepEqual(custom.getRates(), { input: 1, cached: 0.5, output: 2 });
        assert.deepEqual(custom.getRates(300_000), { input: 1, cached: 0.5, output: 2 });
    });

    it('sends the default id when no model id is set', async () => {
        for (const modelId of [undefined, '', '  ']) {
            const { body } = await generate({ config: providerConfig({ modelId }) });
            assert.equal(body.model, DEFAULT_OPENAI_RESPONSES_MODEL_ID, JSON.stringify(modelId));
        }
    });

    it('exports every reasoning effort, lowest first', () => {
        assert.deepEqual(OPENAI_REASONING_EFFORTS, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    });
});
