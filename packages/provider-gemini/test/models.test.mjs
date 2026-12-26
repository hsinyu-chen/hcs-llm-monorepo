import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider, DEFAULT_GEMINI_MODEL_ID, resolveGeminiThinkingLevel } from '../dist/index.js';

const STREAM_PATH = ':streamGenerateContent';
const CACHE_PATH = '/cachedContents';
const CACHE = { name: 'cachedContents/test', model: 'models/gemini-3.8-flash' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];
const DONE = { candidates: [{ content: { role: 'model', parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] };

let originalFetch;
let fetched;
let requests;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetched = [];
    requests = [];
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        fetched.push(url);
        if (url.includes(CACHE_PATH) && init.method === 'POST') {
            return new Response(JSON.stringify(CACHE), { headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes(STREAM_PATH) && init.method === 'POST') {
            requests.push({ url, body: JSON.parse(init.body) });
            return new Response(`data: ${JSON.stringify(DONE)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function models(modelId) {
    return new GeminiProvider().getAvailableModels({ modelId });
}

async function send(modelId, thinkingLevel) {
    requests = [];
    const additionalSettings = thinkingLevel === undefined ? {} : { thinkingLevel };
    const config = { apiKey: 'test-key', modelId, additionalSettings };
    for await (const _ of new GeminiProvider().generateContentStream(config, CONTENTS, '', {})) { /* drain */ }
    assert.equal(requests.length, 1);
    return requests[0];
}

async function thinkingConfig(modelId, thinkingLevel) {
    return (await send(modelId, thinkingLevel)).body.generationConfig.thinkingConfig;
}

describe('GeminiProvider model list', () => {
    it('lists the newest generation first', () => {
        assert.deepEqual(models().map(m => m.id), [
            'gemini-4-hydrogen',
            'gemini-4-neon',
            'gemini-4-carbon',
            'gemini-3.8-flash',
            'gemini-3.6-flash',
            'gemini-3.5-flash-lite',
            'gemini-3.1-pro-preview',
            'gemini-3.1-flash-lite',
            'gemini-3.1-flash-lite-preview',
            'gemini-3-flash-preview',
            'gemini-2.5-flash',
            'gemini-2.5-flash-lite'
        ]);
    });

    it('lists the default model first', () => {
        assert.equal(DEFAULT_GEMINI_MODEL_ID, 'gemini-4-hydrogen');
        assert.equal(models()[0].id, DEFAULT_GEMINI_MODEL_ID);
    });

    it('defines the Gemini 4 thinking levels and rates', () => {
        const list = models();
        const gemini4 = id => {
            const model = list.find(m => m.id === id);
            return { levels: model.allowedThinkingLevels, rates: model.getRates() };
        };
        assert.deepEqual(gemini4('gemini-4-hydrogen'), {
            levels: ['low', 'medium', 'high', 'xhigh'],
            rates: { input: 1.50, output: 7.50, cached: 0.075 }
        });
        assert.deepEqual(gemini4('gemini-4-neon'), {
            levels: ['low', 'medium', 'high', 'xhigh'],
            rates: { input: 3.00, output: 15.00, cached: 0.15 }
        });
        assert.deepEqual(gemini4('gemini-4-carbon'), {
            levels: ['low', 'medium', 'high'],
            rates: { input: 4.00, output: 20.00, cached: 0.20 }
        });
    });

    it('defines gemini-2.5-flash with the budgets of gemini-2.5-flash-lite and the rates of gemini-3.5-flash-lite', () => {
        const list = models();
        const legacy = list.find(m => m.id === 'gemini-2.5-flash');
        assert.equal(legacy.allowedThinkingLevels, undefined);
        assert.deepEqual(legacy.thinkingBudgetLevelMapping, list.find(m => m.id === 'gemini-2.5-flash-lite').thinkingBudgetLevelMapping);
        assert.deepEqual(legacy.getRates(), list.find(m => m.id === 'gemini-3.5-flash-lite').getRates());
    });

    it('sends gemini-2.5-flash a thinking budget, not a level', async () => {
        assert.deepEqual(await thinkingConfig('gemini-2.5-flash', 'low'), { includeThoughts: true, thinkingBudget: 4096 });
        assert.deepEqual(await thinkingConfig('gemini-2.5-flash'), { includeThoughts: true, thinkingBudget: 4096 });
    });
});

describe('GeminiProvider preview alias', () => {
    it('adds the stable definition under a stored -preview id', () => {
        const list = models('gemini-3.8-flash-preview');
        const stable = list.find(m => m.id === 'gemini-3.8-flash');
        const alias = list.at(-1);
        assert.equal(list.length, models().length + 1);
        assert.equal(alias.id, 'gemini-3.8-flash-preview');
        assert.equal(alias.name, 'gemini-3.8-flash-preview');
        assert.equal(alias.contextSize, stable.contextSize);
        assert.deepEqual(alias.allowedThinkingLevels, stable.allowedThinkingLevels);
        assert.deepEqual(alias.getRates(), stable.getRates());
    });

    it('adds the stable definition under a stored -preview-MM-YYYY id', () => {
        const alias = models('gemini-3.6-flash-preview-07-2026').at(-1);
        assert.equal(alias.id, 'gemini-3.6-flash-preview-07-2026');
        assert.deepEqual(alias.allowedThinkingLevels, ['minimal', 'low', 'medium', 'high']);
    });

    it('adds nothing when the id without the suffix is not listed', () => {
        assert.deepEqual(models('gemini-3-pro-preview').map(m => m.id), models().map(m => m.id));
    });

    it('adds nothing when the stored id is listed', () => {
        assert.deepEqual(models('gemini-3.1-flash-lite-preview').map(m => m.id), models().map(m => m.id));
    });

    it('sends the stored preview id with the stable model thinking level', async () => {
        const { url, body } = await send('gemini-3.8-flash-preview');
        assert.ok(url.includes('/models/gemini-3.8-flash-preview:'), url);
        assert.deepEqual(body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: 'LOW' });
    });
});

describe('GeminiProvider thinking level', () => {
    it('asks every listed model to think when no level is stored', async () => {
        for (const { id, thinkingBudgetLevelMapping } of models()) {
            assert.deepEqual(
                await thinkingConfig(id),
                { includeThoughts: true, ...(thinkingBudgetLevelMapping ? { thinkingBudget: 4096 } : { thinkingLevel: 'LOW' }) },
                id
            );
        }
    });

    it('sends a stored minimal to a model that allows it', async () => {
        assert.equal((await thinkingConfig('gemini-3.5-flash-lite', 'minimal')).thinkingLevel, 'MINIMAL');
    });

    it('exports the rule the settings form follows', () => {
        const model = id => models().find(m => m.id === id);
        const stored = thinkingLevel => ({ additionalSettings: { thinkingLevel } });
        assert.equal(resolveGeminiThinkingLevel({}, model('gemini-3.6-flash')), 'low');
        assert.equal(resolveGeminiThinkingLevel({}, model('gemini-2.5-flash-lite')), 'low');
        assert.equal(resolveGeminiThinkingLevel(stored('xhigh'), model('gemini-4-carbon')), 'high');
        assert.equal(resolveGeminiThinkingLevel(stored('high'), undefined), undefined);
        assert.equal(resolveGeminiThinkingLevel(stored('high'), { id: 'no-levels', name: 'No levels' }), undefined);
    });

    it('sends XHIGH to a model that allows it', async () => {
        assert.deepEqual(await thinkingConfig('gemini-4-hydrogen', 'xhigh'), { includeThoughts: true, thinkingLevel: 'XHIGH' });
    });

    it('sends gemini-4-carbon HIGH for a stored xhigh and LOW for a stored minimal', async () => {
        assert.equal((await thinkingConfig('gemini-4-carbon', 'xhigh')).thinkingLevel, 'HIGH');
        assert.equal((await thinkingConfig('gemini-4-carbon', 'minimal')).thinkingLevel, 'LOW');
    });

    it('sends a stored allowed level as it is', async () => {
        assert.deepEqual(await thinkingConfig('gemini-3.1-pro-preview', 'medium'), { includeThoughts: true, thinkingLevel: 'MEDIUM' });
    });

    it('sends the nearest allowed level for a stored level outside the allowed set', async () => {
        assert.equal((await thinkingConfig('gemini-3.8-flash', 'minimal')).thinkingLevel, 'LOW');
        assert.equal((await thinkingConfig('gemini-3.6-flash', 'xhigh')).thinkingLevel, 'HIGH');
    });

    it('sends the lower level when two allowed levels are equally near', async () => {
        const provider = new GeminiProvider();
        const list = provider.getAvailableModels({});
        const gapped = { ...list[0], id: 'gapped', allowedThinkingLevels: ['low', 'high'] };
        provider.getAvailableModels = () => [gapped];
        requests = [];
        const config = { apiKey: 'test-key', modelId: 'gapped', additionalSettings: { thinkingLevel: 'medium' } };
        for await (const _ of provider.generateContentStream(config, CONTENTS, '', {})) { /* drain */ }
        assert.equal(requests[0].body.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
    });

    it('treats a stored string outside the five levels as unset', async () => {
        assert.equal((await thinkingConfig('gemini-3.8-flash', 'max')).thinkingLevel, 'LOW');
        assert.equal((await thinkingConfig('gemini-3-flash-preview', 'max')).thinkingLevel, 'LOW');
        assert.equal((await thinkingConfig('gemini-2.5-flash-lite', 'max')).thinkingBudget, 4096);
    });

    it('sends the budget for a stored level on a budget model', async () => {
        assert.deepEqual(await thinkingConfig('gemini-2.5-flash-lite', 'low'), { includeThoughts: true, thinkingBudget: 4096 });
        assert.deepEqual(await thinkingConfig('gemini-2.5-flash-lite', 'xhigh'), { includeThoughts: true, thinkingBudget: 24576 });
    });

    it('sends no thinking config for an id that is not listed', async () => {
        const { url, body } = await send('gemini-3-pro-preview', 'high');
        assert.ok(url.includes('/models/gemini-3-pro-preview:'), url);
        assert.equal(body.generationConfig.thinkingConfig, undefined);
    });
});

describe('GeminiProvider explicit caching', () => {
    const supportsCaching = config => new GeminiProvider().getCapabilities(config).supportsContextCaching;

    it('reports no context caching for Gemini 4, including the default model', () => {
        assert.equal(supportsCaching({ modelId: 'gemini-4-hydrogen' }), false);
        assert.equal(supportsCaching({}), false);
    });

    it('reports context caching for Gemini 3.x, an unlisted id and no config', () => {
        assert.equal(supportsCaching({ modelId: 'gemini-3.8-flash' }), true);
        assert.equal(supportsCaching({ modelId: 'gemini-3.8-flash-preview' }), true);
        assert.equal(supportsCaching({ modelId: 'gemini-3-pro-preview' }), true);
        assert.equal(supportsCaching(), true);
    });

    it('creates no cache for Gemini 4 and sends no request', async () => {
        const cache = await new GeminiProvider().createCache({ apiKey: 'test-key' }, 'gemini-4-hydrogen', 'System.', CONTENTS, 60);
        assert.equal(cache, null);
        assert.deepEqual(fetched, []);
    });

    it('creates a cache for Gemini 3.x through the v1beta API', async () => {
        const cache = await new GeminiProvider().createCache({ apiKey: 'test-key' }, 'gemini-3.8-flash', 'System.', CONTENTS, 60);
        assert.equal(cache.name, CACHE.name);
        assert.equal(fetched.length, 1);
        assert.ok(fetched[0].includes('/v1beta/cachedContents'), fetched[0]);
    });

    describe('that cannot create the cache', () => {
        const create = (config = { apiKey: 'test-key' }) => new GeminiProvider().createCache(config, 'gemini-3.8-flash', 'System.', CONTENTS, 60);

        it('rejects with the status of a refused request', async () => {
            for (const status of [400, 429]) {
                globalThis.fetch = async () => Response.json({ error: { code: status, message: 'Refused.' } }, { status });
                await assert.rejects(create(), err => err.status === status && err.message.includes('Refused.'));
            }
        });

        it('rejects with the original error when nothing answers', async () => {
            globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
            await assert.rejects(create(), { name: 'TypeError', message: 'Failed to fetch' });
        });

        it('rejects without an API key and sends nothing', async () => {
            await assert.rejects(create({}), /API key is required/);
            assert.deepEqual(fetched, []);
        });

        it('rejects an answer that names no cache', async () => {
            globalThis.fetch = async () => Response.json({});
            await assert.rejects(create(), /no cache name/);
        });
    });
});

describe('GeminiProvider tool call support', () => {
    it('is on unless the profile turns it off', () => {
        const toolCalls = config => {
            const { supportsNativeToolCalls, supportsParallelToolCalls } = new GeminiProvider().getCapabilities(config);
            return [supportsNativeToolCalls, supportsParallelToolCalls];
        };
        assert.deepEqual(toolCalls(), [true, true]);
        assert.deepEqual(toolCalls({ additionalSettings: { supportsNativeToolCalls: false } }), [false, false]);
    });
});
