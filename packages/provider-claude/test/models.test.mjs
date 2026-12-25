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

    it('offers every listed model the levels it has', () => {
        for (const { id } of CLAUDE_MODEL_PRESETS) assert.deepEqual(modelOf(id).allowedThinkingLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
        assert.equal(resolveClaudeThinkingLevel(providerConfig({}, { thinkingLevel: 'max' })), 'max');
        assert.equal(resolveClaudeThinkingLevel(providerConfig()), undefined);
        assert.deepEqual(modelOf('claude-opus-5-6').getRates(900_000), { input: 4, cached: 0.2, output: 20 });
    });

    it('is configured by a key alone and offers no cache to create', () => {
        assert.equal(provider.isConfigured({ apiKey: 'k' }), true);
        assert.equal(provider.isConfigured({ apiKey: ' ' }), false);
        assert.equal(provider.getCapabilities().supportsContextCaching, false);
        assert.equal(provider.getCapabilities(providerConfig({}, { supportsNativeToolCalls: false })).supportsNativeToolCalls, false);
    });
});

describe('ClaudeProvider probe', () => {
    it('lists the models from 5.6 on, with their context size', async () => {
        const older = ['claude-haiku-5-5', 'claude-fable-5-2', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-haiku-4-5-20251001', 'claude-opus-5-20260401', 'something-else'];
        const newer = [{ id: 'claude-opus-5-6', max_input_tokens: 1_000_000 }, { id: 'claude-sonnet-5-10', max_input_tokens: null }, { id: 'claude-haiku-6' }, { id: 'claude-opus-5-7-20270101' }];
        respondWith(json({ data: [...older.map(id => ({ id })), { id: 7 }, ...newer] }));
        assert.deepEqual(await provider.probe(providerConfig()), {
            ok: true,
            models: [{ id: 'claude-opus-5-6', contextSize: 1_000_000 }, { id: 'claude-sonnet-5-10' }, { id: 'claude-haiku-6' }, { id: 'claude-opus-5-7-20270101' }]
        });
        assert.equal(requests[0].url, `${BASE_URL}/v1/models?limit=1000`);
        assert.equal(requests[0].headers['authorization'], 'Bearer test-key');
        assert.equal(requests[0].headers['anthropic-dangerous-direct-browser-access'], 'true');
    });

    it('reports a wrong key without quoting it', async () => {
        respondWith(errorAnswer(401, 'authentication_error', 'invalid x-api-key test-key'));
        const wrong = await provider.probe(providerConfig());
        assert.equal(wrong.reason, 'unauthorized');
        assert.equal(wrong.message.includes('test-key'), false);
    });

    it('does not take another JSON answer for this service', async () => {
        for (const body of [{ models: [] }, null, []]) {
            respondWith(json(body));
            assert.equal((await provider.probe(providerConfig())).reason, 'not-this-server');
        }
    });
});

describe('ClaudeProvider countTokens', () => {
    it('counts the texts, tool calls and tool results of all messages as one text', async () => {
        respondWith(json({ input_tokens: 42 }));
        const contents = [{ role: 'model', parts: [{ text: 'One' }, { functionCall: { name: 'look', args: {} } }] }, { role: 'user', parts: [{ functionResponse: { name: 'look', response: { seen: 'door' } } }, { text: 'Two' }] }];
        assert.equal(await provider.countTokens(providerConfig(), 'claude-opus-5-6', contents), 42);
        assert.equal(requests[0].url, `${BASE_URL}/v1/messages/count_tokens`);
        assert.deepEqual(requests[0].body, { model: 'claude-opus-5-6', messages: [{ role: 'user', content: 'One\nlook {}\n{"seen":"door"}\nTwo' }] });
    });

    it('answers 0 for no text without a request, and rejects with the code of an error', async () => {
        assert.equal(await provider.countTokens(providerConfig(), 'm', [{ role: 'user', parts: [{ text: ' ' }] }]), 0);
        assert.equal(requests.length, 0);
        respondWith(errorAnswer(429, 'rate_limit_error', 'Slow down'));
        await assert.rejects(provider.countTokens(providerConfig(), 'm', [{ role: 'user', parts: [{ text: 'Hi' }] }]), e => e.status === 429);
    });
});
