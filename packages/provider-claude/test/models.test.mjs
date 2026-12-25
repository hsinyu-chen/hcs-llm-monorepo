import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CLAUDE_MODEL_PRESETS, ClaudeProvider, DEFAULT_CLAUDE_MODEL_ID, resolveClaudeThinkingLevel } from '../dist/index.js';
import { BASE_URL, errorAnswer, providerConfig, requests, respondWith } from './helpers.mjs';

const provider = new ClaudeProvider();
const json = body => () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const modelOf = (id, config = providerConfig({ modelId: id })) => provider.getAvailableModels(config).find(m => m.id === id);

describe('ClaudeProvider models', () => {
    it('lists the default first and an unlisted id with the prices of the profile', () => {
        assert.equal(provider.getDefaultModelId(), DEFAULT_CLAUDE_MODEL_ID);
        assert.equal(provider.getAvailableModels({})[0].id, DEFAULT_CLAUDE_MODEL_ID);
        assert.equal(provider.getAvailableModels({}).length, CLAUDE_MODEL_PRESETS.length);
        const custom = modelOf('claude-next', providerConfig({ modelId: 'claude-next', inputPrice: 3, outputPrice: '' }));
        assert.equal(custom.name, 'Custom: claude-next');
        assert.deepEqual(custom.getRates(), { input: 3, cached: 0, output: 0 });
    });

    it('charges a long prompt of Haiku 5.5 at the higher rates as a whole', () => {
        const { getRates } = modelOf('claude-haiku-5-5');
        assert.deepEqual(getRates(100_000), { input: 0.10, cached: 0.01, output: 0.50 });
        assert.deepEqual(getRates(100_001), { input: 0.50, cached: 0.05, output: 2.50 });
        assert.deepEqual(modelOf('claude-opus-5-6').getRates(900_000), { input: 4, cached: 0.2, output: 20 });
    });

    it('offers to turn thinking off only where the model can', () => {
        const canStop = CLAUDE_MODEL_PRESETS.filter(p => modelOf(p.id).allowedThinkingLevels.includes('none')).map(p => p.id);
        assert.deepEqual(canStop, ['claude-haiku-5-5']);
        assert.equal(resolveClaudeThinkingLevel(providerConfig({}, { thinkingLevel: 'None' })), 'low');
        assert.equal(resolveClaudeThinkingLevel(providerConfig()), undefined);
    });

    it('is configured by a key alone and offers no cache to create', () => {
        assert.equal(provider.isConfigured({ apiKey: 'k' }), true);
        assert.equal(provider.isConfigured({ apiKey: ' ' }), false);
        assert.equal(provider.getCapabilities().supportsContextCaching, false);
        assert.equal(provider.getCapabilities(providerConfig({}, { supportsNativeToolCalls: false })).supportsNativeToolCalls, false);
    });
});

describe('ClaudeProvider probe', () => {
    it('lists the models, the known ones first, with their context size', async () => {
        respondWith(json({ data: [{ id: 'claude-new', max_input_tokens: 5 }, { id: 'claude-haiku-5-5', max_input_tokens: 1_000_000 }, { id: 7 }, { id: DEFAULT_CLAUDE_MODEL_ID, max_input_tokens: null }] }));
        assert.deepEqual(await provider.probe(providerConfig()), {
            ok: true,
            models: [{ id: DEFAULT_CLAUDE_MODEL_ID }, { id: 'claude-haiku-5-5', contextSize: 1_000_000 }, { id: 'claude-new', contextSize: 5 }]
        });
        assert.equal(requests[0].url, `${BASE_URL}/v1/models?limit=1000`);
        assert.equal(requests[0].headers['authorization'], 'Bearer test-key');
        assert.equal(requests[0].headers['anthropic-dangerous-direct-browser-access'], 'true');
    });

    it('tells a wrong key from an account that forbids browsers', async () => {
        respondWith(errorAnswer(401, 'authentication_error', 'invalid x-api-key test-key'));
        const wrong = await provider.probe(providerConfig());
        assert.equal(wrong.reason, 'unauthorized');
        assert.equal(wrong.message.includes('test-key'), false);
        respondWith(errorAnswer(401, 'authentication_error', 'CORS requests are not allowed for this Organization'));
        const forbidden = await provider.probe(providerConfig());
        assert.equal(forbidden.reason, 'http');
        assert.equal(forbidden.status, 401);
    });

    it('does not take another JSON answer for this service', async () => {
        for (const body of [{ models: [] }, null, []]) {
            respondWith(json(body));
            assert.equal((await provider.probe(providerConfig())).reason, 'not-this-server');
        }
    });
});

describe('ClaudeProvider countTokens', () => {
    it('counts the text of all messages as one', async () => {
        respondWith(json({ input_tokens: 42 }));
        const contents = [{ role: 'model', parts: [{ text: 'One' }, { functionCall: { name: 'look', args: {} } }] }, { role: 'user', parts: [{ text: 'Two' }] }];
        assert.equal(await provider.countTokens(providerConfig(), 'claude-haiku-5-5', contents), 42);
        assert.equal(requests[0].url, `${BASE_URL}/v1/messages/count_tokens`);
        assert.deepEqual(requests[0].body, { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'One\n\nTwo' }] });
    });

    it('answers 0 for no text without a request, and rejects with the code of an error', async () => {
        assert.equal(await provider.countTokens(providerConfig(), 'm', [{ role: 'user', parts: [{ text: ' ' }] }]), 0);
        assert.equal(requests.length, 0);
        respondWith(errorAnswer(429, 'rate_limit_error', 'Slow down'));
        await assert.rejects(provider.countTokens(providerConfig(), 'm', [{ role: 'user', parts: [{ text: 'Hi' }] }]), e => e.status === 429);
    });
});
