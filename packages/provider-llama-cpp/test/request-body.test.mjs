import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LLAMA_REASONING_BUDGETS, LlamaCppProvider, resolveLlamaThinking } from '../dist/index.js';

const BASE_URL = 'http://llama.test';

const SSE = [
    'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
    'data: [DONE]',
    ''
].join('\n\n');

let originalFetch;
let chatBodies = [];
let respondProps;
let respondTokenize;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    respondProps = () => Response.json({ model_alias: 'props-model' });
    respondTokenize = () => Response.json({ tokens: [1, 2, 3] });
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.endsWith('/chat/completions')) {
            chatBodies.push(JSON.parse(init.body));
            return new Response(SSE, { headers: { 'Content-Type': 'text/event-stream' } });
        }
        if (url.endsWith('/props')) return respondProps();
        if (url.endsWith('/tokenize')) return respondTokenize();
        if (url.includes('/slots')) return Response.json({});
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    LlamaCppProvider.invalidatePropsCache();
});

async function generate(additionalSettings = {}, generateConfig = {}, configOverrides = {}) {
    chatBodies = [];
    const provider = new LlamaCppProvider();
    const providerConfig = { baseUrl: BASE_URL, modelId: 'test-model', additionalSettings, ...configOverrides };
    const contents = [{ role: 'user', parts: [{ text: 'Hello' }] }];
    const chunks = [];
    for await (const chunk of provider.generateContentStream(providerConfig, contents, '', generateConfig)) {
        chunks.push(chunk);
    }
    assert.equal(chatBodies.length, 1);
    return { body: chatBodies[0], chunks };
}

describe('LlamaCppProvider images', () => {
    async function generateWith(contents) {
        chatBodies = [];
        for await (const chunk of new LlamaCppProvider().generateContentStream({ baseUrl: BASE_URL }, contents, '', {})) void chunk;
    }

    it('sends an image as a data URL', async () => {
        await generateWith([{ role: 'user', parts: [{ image: { mimeType: 'image/png', data: 'UE5H' } }, { text: 'Look.' }] }]);
        assert.deepEqual(chatBodies[0].messages, [{
            role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,UE5H' } }, { type: 'text', text: 'Look.' }]
        }]);
    });

    it('sends no chat request with an image that cannot be sent', async () => {
        await assert.rejects(generateWith([{ role: 'model', parts: [{ image: { mimeType: 'image/png', data: 'UE5H' } }] }]), /user message/);
        assert.equal(chatBodies.length, 0);
    });
});

describe('LlamaCppProvider request body', () => {
    it('sends the model, streaming options and sampling settings', async () => {
        const { body } = await generate(
            { topP: 0.95, topK: 64, minP: 0.05 },
            {},
            { temperature: 1, frequency_penalty: 0.1, presence_penalty: 0.2 }
        );
        assert.equal(body.model, 'test-model');
        assert.equal(body.stream, true);
        assert.deepEqual(body.stream_options, { include_usage: true });
        assert.equal(body.cache_prompt, true);
        assert.equal(body.temperature, 1);
        assert.equal(body.frequency_penalty, 0.1);
        assert.equal(body.presence_penalty, 0.2);
        assert.equal(body.top_p, 0.95);
        assert.equal(body.top_k, 64);
        assert.equal(body.min_p, 0.05);
        assert.deepEqual(body.messages, [{ role: 'user', content: 'Hello' }]);
    });

    it('omits sampling settings that are not set', async () => {
        const { body } = await generate();
        for (const key of ['temperature', 'frequency_penalty', 'presence_penalty', 'top_p', 'top_k', 'min_p']) {
            assert.equal(key in body, false, key);
        }
    });

    it('sends the repetition penalty setting as repeat_penalty', async () => {
        const { body } = await generate({ repetitionPenalty: 1.1 });
        assert.equal(body.repeat_penalty, 1.1);
        assert.equal('repetition_penalty' in body, false);
    });

    it('omits repeat_penalty when the repetition penalty is not set', async () => {
        const { body } = await generate();
        assert.equal('repeat_penalty' in body, false);
    });

    it('sends the max tokens setting as max_tokens', async () => {
        const { body } = await generate({}, {}, { maxOutputTokens: 4096 });
        assert.equal(body.max_tokens, 4096);
        assert.equal('n_predict' in body, false);
    });

    it('omits max_tokens when the max tokens setting is not set', async () => {
        for (const configOverrides of [{}, { maxOutputTokens: '' }]) {
            const { body } = await generate({}, {}, configOverrides);
            assert.equal('max_tokens' in body, false, JSON.stringify(configOverrides));
        }
    });

    it('turns thinking on unless the profile stores false', async () => {
        for (const enableThinking of [undefined, null, '', true]) {
            const { body } = await generate(enableThinking === undefined ? {} : { enableThinking });
            assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true }, String(enableThinking));
            assert.equal(body.reasoning_budget_tokens, 4096, String(enableThinking));
        }
        assert.deepEqual((await generate({ enableThinking: false })).body.chat_template_kwargs, { enable_thinking: false });
    });

    it('sends reasoning_budget_tokens for each reasoning effort when thinking is on', async () => {
        const expected = { low: 512, medium: 4096, high: 8192, unknown: 4096, toString: 4096 };
        for (const [reasoningEffort, budget] of Object.entries(expected)) {
            const { body } = await generate({ enableThinking: true, reasoningEffort });
            assert.equal(body.reasoning_budget_tokens, budget, reasoningEffort);
            assert.equal('reasoning_budget' in body, false, reasoningEffort);
        }
    });

    it('exports the budget table', () => {
        assert.deepEqual(LLAMA_REASONING_BUDGETS, { low: 512, medium: 4096, high: 8192 });
    });

    it('resolves each tier to itself and any other value to medium', () => {
        const resolve = reasoningEffort => resolveLlamaThinking({ additionalSettings: { reasoningEffort } });
        for (const effort of ['low', 'medium', 'high']) {
            assert.equal(resolve(effort), effort);
        }
        for (const value of [undefined, null, '', 'minimal', 'toString', 4096]) {
            assert.equal(resolve(value), 'medium', String(value));
        }
    });

    it('sends no reasoning budget when thinking is off', async () => {
        const { body } = await generate({ enableThinking: false, reasoningEffort: 'high' });
        for (const key of ['reasoning_budget_tokens', 'thinking_budget_tokens', 'reasoning_budget']) {
            assert.equal(key in body, false, key);
        }
    });

    it('exports the rule the settings form follows', () => {
        assert.equal(resolveLlamaThinking({}), 'medium');
        assert.equal(resolveLlamaThinking({ additionalSettings: { enableThinking: false, reasoningEffort: 'high' } }), undefined);
    });

    it('sends a json_schema response_format for a response schema', async () => {
        const schema = { type: 'object', properties: { a: { type: 'string', description: 'x' } }, required: ['a'] };
        const { body } = await generate({}, { responseSchema: schema });
        assert.deepEqual(body.response_format, {
            type: 'json_schema',
            json_schema: {
                name: 'structured_output',
                strict: true,
                schema: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false, required: ['a'] }
            }
        });
    });

    it('leaves the optional keys, definitions and references of a response schema as they are', async () => {
        const schema = {
            $defs: { person: { type: 'object', properties: { place: { type: 'string' } }, required: [], additionalProperties: false } },
            type: 'object',
            properties: { summary: { type: 'string' }, pete: { $ref: '#/$defs/person' } },
            required: ['summary'],
            additionalProperties: false
        };
        const { body } = await generate({}, { responseSchema: schema });
        assert.deepEqual(body.response_format.json_schema.schema, schema);
    });

    it('sends no id_slot to a server with one slot', async () => {
        respondProps = () => Response.json({ total_slots: 1 });
        const { body } = await generate();
        assert.equal('id_slot' in body, false);
    });

    it('pins slot 0 with id_slot on a server with several slots', async () => {
        respondProps = () => Response.json({ total_slots: 4 });
        const { body } = await generate();
        assert.equal(body.id_slot, 0);
    });

    it('sends no id_slot when /props fails', async (t) => {
        t.mock.method(console, 'warn', () => {});
        for (const fail of [() => new Response('boom', { status: 500 }), () => { throw new TypeError('fetch failed'); }]) {
            LlamaCppProvider.invalidatePropsCache();
            respondProps = fail;
            const { body } = await generate();
            assert.equal('id_slot' in body, false);
        }
    });

    it('keeps the length of the system prompt, or all when it cannot be counted, which it warns of without the answer', async t => {
        const warn = t.mock.method(console, 'warn', () => {});
        const sendWithSystem = async () => {
            chatBodies = [];
            for await (const chunk of new LlamaCppProvider().generateContentStream({ baseUrl: BASE_URL }, [{ role: 'user', parts: [{ text: 'Hello' }] }], 'System', {})) void chunk;
            return chatBodies[0].n_keep;
        };
        assert.equal(await sendWithSystem(), 3);
        assert.equal(warn.mock.callCount(), 0);

        respondTokenize = () => new Response('cannot read: System', { status: 500 });
        assert.equal(await sendWithSystem(), -1);
        assert.deepEqual(warn.mock.calls.map(call => call.arguments), [['[LlamaCpp] Counting the system prompt failed, so n_keep is -1:', 500]]);
    });

    it('keeps the cache lane and read-only flag out of the body', async () => {
        const { body } = await generate({}, { cachedContentName: 'A', cacheLane: 'L', cachedContentReadOnly: true });
        assert.equal('cacheLane' in body, false);
        assert.equal('cachedContentReadOnly' in body, false);
    });

    it('pairs tool calls and results without ids by position', async () => {
        chatBodies = [];
        const contents = [
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [{ functionCall: { name: 'look', args: {} } }, { functionCall: { name: 'walk', args: {} } }] },
            { role: 'user', parts: [{ functionResponse: { name: 'look', response: { ok: true } } }, { functionResponse: { name: 'walk', response: { ok: true } } }] }
        ];
        for await (const _ of new LlamaCppProvider().generateContentStream({ baseUrl: BASE_URL, modelId: 'test-model' }, contents, '', {})) { /* drain */ }
        const [, assistant, ...tools] = chatBodies[0].messages;
        assert.deepEqual(assistant.tool_calls.map(c => c.id), ['call_0_0', 'call_0_1']);
        assert.deepEqual(tools.map(t => t.tool_call_id), ['call_0_0', 'call_0_1']);
    });

    it('yields the streamed text and usage', async () => {
        const { chunks } = await generate();
        assert.deepEqual(chunks.filter(c => c.text !== undefined), [{ text: 'Hi' }]);
        const usage = chunks.find(c => c.usageMetadata)?.usageMetadata;
        assert.equal(usage.prompt, 3);
        assert.equal(usage.candidates, 1);
    });
});

describe('LlamaCppProvider tool call support', () => {
    it('is off unless the profile turns it on', () => {
        const toolCalls = config => {
            const { supportsNativeToolCalls, supportsParallelToolCalls } = new LlamaCppProvider().getCapabilities(config);
            return [supportsNativeToolCalls, supportsParallelToolCalls];
        };
        assert.deepEqual(toolCalls(), [false, false]);
        assert.deepEqual(toolCalls({ additionalSettings: { supportsNativeToolCalls: true } }), [true, false]);
        assert.deepEqual(toolCalls({ additionalSettings: { supportsParallelToolCalls: true } }), [false, true]);
    });
});
