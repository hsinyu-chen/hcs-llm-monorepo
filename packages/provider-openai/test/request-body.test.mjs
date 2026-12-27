import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIProvider, OpenAIResponsesProvider, resolveOpenAIChatTemplateKwargs } from '../dist/index.js';

const BASE_URL = 'http://openai.test/v1';

const SSE = [
    'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
    'data: [DONE]',
    ''
].join('\n\n');

let originalFetch;
let chatRequests = [];

beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.endsWith('/chat/completions')) {
            chatRequests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
            return new Response(SSE, { headers: { 'Content-Type': 'text/event-stream' } });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

async function generate(additionalSettings = {}, generateConfig = {}, configOverrides = {}) {
    chatRequests = [];
    const provider = new OpenAIProvider();
    const providerConfig = { baseUrl: BASE_URL, apiKey: 'test-key', modelId: 'test-model', additionalSettings, ...configOverrides };
    const contents = [{ role: 'user', parts: [{ text: 'Hello' }] }];
    const chunks = [];
    for await (const chunk of provider.generateContentStream(providerConfig, contents, '', generateConfig)) {
        chunks.push(chunk);
    }
    assert.equal(chatRequests.length, 1);
    return { request: chatRequests[0], body: chatRequests[0].body, chunks };
}

describe('OpenAIProvider images', () => {
    const contents = [{ role: 'user', parts: [{ image: { mimeType: 'image/png', data: 'UE5H' } }, { text: 'Look.' }] }];
    const provider = new OpenAIProvider();

    it('sends an image as a data URL', async () => {
        chatRequests = [];
        for await (const chunk of provider.generateContentStream({ baseUrl: BASE_URL }, contents, '', {})) void chunk;
        assert.deepEqual(chatRequests[0].body.messages, [{
            role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,UE5H' } }, { type: 'text', text: 'Look.' }]
        }]);
    });

    it('rejects an image that cannot be sent without a request', async () => {
        chatRequests = [];
        const run = provider.generateContentStream({ baseUrl: BASE_URL }, [{ role: 'model', parts: contents[0].parts }], '', {});
        await assert.rejects(run.next(), /user message/);
        assert.equal(chatRequests.length, 0);
    });

    it('rejects a count of images, which it can only estimate for text', async () => {
        await assert.rejects(provider.countTokens({}, 'test-model', contents), /cannot count/);
    });

    it('cannot tell whether a model takes images', () => {
        assert.equal('supportsImageInput' in provider.getCapabilities({ baseUrl: BASE_URL, modelId: 'test-model' }), false);
    });
});

describe('OpenAIProvider request body', () => {
    it('posts to the chat completions endpoint with the API key', async () => {
        const { request } = await generate();
        assert.equal(request.url, `${BASE_URL}/chat/completions`);
        assert.equal(request.headers['Authorization'], 'Bearer test-key');
    });

    it('rejects without a request when the base URL is blank', async () => {
        chatRequests = [];
        for (const baseUrl of [undefined, '', '  ', '/']) {
            const run = new OpenAIProvider().generateContentStream({ baseUrl, apiKey: 'test-key' }, [{ role: 'user', parts: [{ text: 'Hello' }] }], '', {});
            await assert.rejects(run.next(), /needs a base URL/, JSON.stringify(baseUrl));
        }
        assert.equal(chatRequests.length, 0);
    });

    it('sends no Authorization header when the API key is empty or blank', async () => {
        for (const apiKey of [undefined, '', '   ']) {
            const { request } = await generate({}, {}, { apiKey });
            assert.equal('Authorization' in request.headers, false, JSON.stringify(apiKey));
            assert.equal(request.headers['Content-Type'], 'application/json');
        }
    });

    it('sends the API key without surrounding whitespace', async () => {
        const { request } = await generate({}, {}, { apiKey: '  test-key\n' });
        assert.equal(request.headers['Authorization'], 'Bearer test-key');
    });

    it('trims the base URL and drops trailing slashes without adding /v1', async () => {
        const { request } = await generate({}, {}, { baseUrl: '  http://openai.test/  ' });
        assert.equal(request.url, 'http://openai.test/chat/completions');
    });

    it('sends the model, streaming options and sampling settings', async () => {
        const { body } = await generate({}, {}, {
            temperature: 1, frequency_penalty: 0.1, presence_penalty: 0.2, maxOutputTokens: 256
        });
        assert.equal(body.model, 'test-model');
        assert.equal(body.stream, true);
        assert.deepEqual(body.stream_options, { include_usage: true });
        assert.equal(body.temperature, 1);
        assert.equal(body.frequency_penalty, 0.1);
        assert.equal(body.presence_penalty, 0.2);
        assert.equal(body.max_tokens, 256);
        assert.deepEqual(body.messages, [{ role: 'user', content: 'Hello' }]);
    });

    it('omits sampling settings that are not set', async () => {
        const { body } = await generate();
        for (const key of ['temperature', 'frequency_penalty', 'presence_penalty', 'max_tokens']) {
            assert.equal(key in body, false, key);
        }
    });

    it('names the output cap max_completion_tokens for the API of OpenAI only', async () => {
        const capOf = async baseUrl => {
            const { max_tokens, max_completion_tokens } = (await generate({}, {}, { baseUrl, maxOutputTokens: 256 })).body;
            return { max_tokens, max_completion_tokens };
        };
        for (const baseUrl of ['https://api.openai.com/v1', 'https://API.openai.com/v1/', 'https://eu.api.openai.com/v1', 'https://api.openai.com:443/v1', 'https://api.openai.com']) {
            assert.deepEqual(await capOf(baseUrl), { max_tokens: undefined, max_completion_tokens: 256 }, baseUrl);
        }
        for (const baseUrl of ['http://localhost:8000/v1', 'https://api.openai.com.example.com/v1', 'https://proxy.example.com/api.openai.com/v1', 'https://my-api.openai.com/v1', '/openai/v1']) {
            assert.deepEqual(await capOf(baseUrl), { max_tokens: 256, max_completion_tokens: undefined }, baseUrl);
        }
    });

    it('sends chat_template_kwargs at the top level when useChatTemplateKwargs is on', async () => {
        const { body } = await generate({ useChatTemplateKwargs: true, enableThinking: true, reasoningEffort: 'high' });
        assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true, reasoning_effort: 'high' });
        assert.equal('extra_body' in body, false);
    });

    it('defaults chat_template_kwargs to thinking on and low effort', async () => {
        for (const blank of [undefined, null, '']) {
            const { body } = await generate({ useChatTemplateKwargs: true, enableThinking: blank, reasoningEffort: blank });
            assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true, reasoning_effort: 'low' }, String(blank));
        }
    });

    it('turns thinking off for a stored false', async () => {
        const { body } = await generate({ useChatTemplateKwargs: true, enableThinking: false });
        assert.equal(body.chat_template_kwargs.enable_thinking, false);
    });

    it('exports the rule the settings form follows', () => {
        assert.equal(resolveOpenAIChatTemplateKwargs({}), undefined);
        assert.equal(resolveOpenAIChatTemplateKwargs({ additionalSettings: { enableThinking: true } }), undefined);
        assert.deepEqual(
            resolveOpenAIChatTemplateKwargs({ additionalSettings: { useChatTemplateKwargs: true, reasoningEffort: 'high' } }),
            { enable_thinking: true, reasoning_effort: 'high' }
        );
    });

    it('sends no chat_template_kwargs when useChatTemplateKwargs is off', async () => {
        const { body } = await generate({ enableThinking: true });
        assert.equal('chat_template_kwargs' in body, false);
        assert.equal('extra_body' in body, false);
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

    it('pairs tool calls and results without ids by position', async () => {
        chatRequests = [];
        const contents = [
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [{ functionCall: { name: 'look', args: { at: 'door' } } }, { functionCall: { name: 'walk', args: {} } }] },
            { role: 'user', parts: [{ functionResponse: { name: 'look', response: { seen: 'door' } } }, { functionResponse: { name: 'walk', response: 'ok' } }] }
        ];
        for await (const _ of new OpenAIProvider().generateContentStream({ baseUrl: BASE_URL }, contents, '', {})) { /* drain */ }
        assert.deepEqual(chatRequests[0].body.messages.slice(1), [
            {
                role: 'assistant',
                content: null,
                tool_calls: [
                    { id: 'call_0_0', type: 'function', function: { name: 'look', arguments: '{"at":"door"}' } },
                    { id: 'call_0_1', type: 'function', function: { name: 'walk', arguments: '{}' } }
                ]
            },
            { role: 'tool', tool_call_id: 'call_0_0', content: '{"seen":"door"}' },
            { role: 'tool', tool_call_id: 'call_0_1', content: 'ok' }
        ]);
    });

    it('yields the streamed text and usage', async () => {
        const { chunks } = await generate();
        assert.deepEqual(chunks.filter(c => c.text !== undefined), [{ text: 'Hi' }]);
        assert.deepEqual(chunks.find(c => c.usageMetadata)?.usageMetadata, { prompt: 3, candidates: 1, cached: 0 });
    });
});

describe('OpenAI providers', () => {
    it('leave a key that the service quotes out of the error', async () => {
        globalThis.fetch = async () => new Response('No such key: test-key.', { status: 401 });
        for (const provider of [new OpenAIProvider(), new OpenAIResponsesProvider()]) {
            const run = provider.generateContentStream({ baseUrl: BASE_URL, apiKey: ' test-key ' }, [{ role: 'user', parts: [{ text: 'Hello' }] }], '', {});
            await assert.rejects(run.next(), { status: 401, message: 'OpenAI API error (401): No such key: •••.' });
        }
    });

    it('leave it out of a failed probe, one that answers 200 included', async () => {
        for (const status of [401, 200]) {
            globalThis.fetch = async () => Response.json({ msg: 'No such key: test-key.' }, { status });
            for (const provider of [new OpenAIProvider(), new OpenAIResponsesProvider()]) {
                const { message } = await provider.probe({ baseUrl: BASE_URL, apiKey: ' test-key ' });
                assert.equal(message, '{"msg":"No such key: •••."}', String(status));
            }
        }
    });
});

describe('OpenAIProvider isConfigured', () => {
    it('requires only a base URL', () => {
        const provider = new OpenAIProvider();
        assert.equal(provider.isConfigured({ baseUrl: BASE_URL }), true);
        assert.equal(provider.isConfigured({ baseUrl: BASE_URL, apiKey: '  ' }), true);
        assert.equal(provider.isConfigured({ baseUrl: BASE_URL, apiKey: 'test-key' }), true);
        for (const baseUrl of ['   ', '/', ' // ']) assert.equal(provider.isConfigured({ baseUrl, apiKey: 'test-key' }), false, baseUrl);
        assert.equal(provider.isConfigured({ apiKey: 'test-key' }), false);
    });
});
