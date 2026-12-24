import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_OPENAI_MODEL_ID, OPENAI_MODEL_PRESETS, OpenAIProvider } from '../dist/index.js';

const BASE_URL = 'http://openai.test/v1';
const SSE = [
    'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":"stop"}]}',
    'data: [DONE]',
    ''
].join('\n\n');

let originalFetch;
let bodies;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    bodies = [];
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.endsWith('/chat/completions')) {
            bodies.push(JSON.parse(init.body));
            return new Response(SSE, { headers: { 'Content-Type': 'text/event-stream' } });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe('OpenAIProvider model list', () => {
    it('lists the exported presets with their names and context sizes', () => {
        const models = new OpenAIProvider().getAvailableModels({ baseUrl: BASE_URL });
        assert.deepEqual(
            models.map(({ id, name, contextSize }) => ({ id, name, contextSize })),
            OPENAI_MODEL_PRESETS.map(({ id, name, contextSize }) => ({ id, name, contextSize }))
        );
    });

    it('lists the default model', () => {
        const models = new OpenAIProvider().getAvailableModels({ baseUrl: BASE_URL });
        assert.ok(models.some(m => m.id === DEFAULT_OPENAI_MODEL_ID));
    });

    it('rates a preset at the profile prices, not its list price', () => {
        const config = { baseUrl: BASE_URL, inputPrice: 1, cacheInputPrice: 0.5, outputPrice: 2 };
        const [first] = new OpenAIProvider().getAvailableModels(config);
        assert.deepEqual(first.getRates(), { input: 1, cached: 0.5, output: 2 });
    });

    it('adds a custom entry for a stored id that is not a preset', () => {
        const models = new OpenAIProvider().getAvailableModels({ baseUrl: BASE_URL, modelId: 'o3-mini' });
        assert.equal(models.length, OPENAI_MODEL_PRESETS.length + 1);
        assert.deepEqual({ id: models.at(-1).id, name: models.at(-1).name }, { id: 'o3-mini', name: 'Custom: o3-mini' });
    });
});

describe('OpenAIProvider default model', () => {
    it('returns the exported default id', () => {
        assert.equal(new OpenAIProvider().getDefaultModelId(), DEFAULT_OPENAI_MODEL_ID);
    });

    it('sends the default id when no model id is set', async () => {
        for (const modelId of [undefined, '', '  ']) {
            bodies = [];
            const config = { baseUrl: BASE_URL, modelId };
            for await (const _ of new OpenAIProvider().generateContentStream(config, [{ role: 'user', parts: [{ text: 'Hello' }] }], '', {})) { /* drain */ }
            assert.equal(bodies.length, 1);
            assert.equal(bodies[0].model, DEFAULT_OPENAI_MODEL_ID, JSON.stringify(modelId));
        }
    });
});

describe('OpenAIProvider tool call support', () => {
    it('is on unless the profile turns it off', () => {
        const toolCalls = config => {
            const { supportsNativeToolCalls, supportsParallelToolCalls } = new OpenAIProvider().getCapabilities(config);
            return [supportsNativeToolCalls, supportsParallelToolCalls];
        };
        assert.deepEqual(toolCalls(), [true, true]);
        assert.deepEqual(toolCalls({ additionalSettings: { supportsNativeToolCalls: false } }), [false, false]);
    });
});
