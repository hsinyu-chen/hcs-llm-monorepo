import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIResponsesProvider, resolveOpenAIResponsesReasoning } from '../dist/index.js';
import { BASE_URL, completed, generate, providerConfig, requests, respondWith, sse, textDelta } from './responses-helpers.mjs';

const TOOL = { name: 'look', description: 'Looks.', parameters: { type: 'object', properties: { at: { type: 'string' } } } };
const SCHEMA = { type: 'object', properties: { mood: { type: 'string', enum: ['', 'calm'], description: 'x' } }, required: ['mood'] };

describe('OpenAIResponsesProvider request', () => {
    it('posts to {baseUrl}/responses with the API key', async () => {
        const { request } = await generate();
        assert.equal(request.url, `${BASE_URL}/responses`);
        assert.equal(request.headers['Authorization'], 'Bearer test-key');
        assert.equal(request.headers['Content-Type'], 'application/json');
    });

    it('uses api.openai.com when the base URL is blank, and trims a given one', async () => {
        await generate({ config: providerConfig({ baseUrl: '  ' }) });
        assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
        await generate({ config: providerConfig({ baseUrl: ' http://proxy.test/v1/ ' }) });
        assert.equal(requests[0].url, 'http://proxy.test/v1/responses');
    });

    it('sends store false, streaming without obfuscation, and the system instruction as the first developer message', async () => {
        const { body } = await generate({ system: 'Be brief.' });
        assert.equal(body.model, 'gpt-6.2-sol');
        assert.equal(body.store, false);
        assert.equal(body.stream, true);
        assert.deepEqual(body.stream_options, { include_obfuscation: false });
        assert.deepEqual(body.input, [
            { role: 'developer', content: [{ type: 'input_text', text: 'Be brief.' }] },
            { role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }
        ]);
    });

    it('sends no developer message for an empty system instruction', async () => {
        const { body } = await generate();
        assert.deepEqual(body.input, [{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }]);
    });

    it('never sends instructions, include, parallel_tool_calls, previous_response_id, prompt_cache_key, truncation or penalties', async () => {
        const { body } = await generate({
            config: providerConfig({ frequency_penalty: 0.2, presence_penalty: 0.3 }),
            system: 'Be brief.',
            genConfig: { tools: [TOOL], frequency_penalty: 0.2, presence_penalty: 0.3 }
        });
        for (const key of ['instructions', 'include', 'parallel_tool_calls', 'previous_response_id', 'prompt_cache_key', 'truncation', 'frequency_penalty', 'presence_penalty']) {
            assert.equal(key in body, false, key);
        }
    });

    it('sends max_output_tokens from the request before the profile', async () => {
        assert.equal((await generate({ config: providerConfig({ maxOutputTokens: 512 }) })).body.max_output_tokens, 512);
        assert.equal((await generate({ config: providerConfig({ maxOutputTokens: 512 }), genConfig: { maxOutputTokens: 64 } })).body.max_output_tokens, 64);
        for (const maxOutputTokens of [undefined, '']) {
            assert.equal('max_output_tokens' in (await generate({ config: providerConfig({ maxOutputTokens }) })).body, false);
        }
    });

    it('sends tools as non-strict functions with the tool choice', async () => {
        const toolConfig = { type: 'function', name: 'look' };
        const { body } = await generate({ genConfig: { tools: [TOOL], toolConfig } });
        assert.deepEqual(body.tools, [{ type: 'function', name: 'look', description: 'Looks.', parameters: TOOL.parameters, strict: false }]);
        assert.deepEqual(body.tool_choice, toolConfig);
    });

    it('sends a strict json_schema text format for a response schema without tools', async () => {
        const { body } = await generate({ genConfig: { responseSchema: SCHEMA } });
        assert.deepEqual(body.text, {
            format: {
                type: 'json_schema',
                name: 'structured_output',
                strict: true,
                schema: { type: 'object', properties: { mood: { type: 'string', enum: ['', 'calm'] } }, additionalProperties: false, required: ['mood'] }
            }
        });
    });

    it('asks for optional keys as null and gives an answer without them', async () => {
        const text = { type: 'string' };
        respondWith(sse(textDelta('{"mood":null,"sum'), textDelta('mary":"x"}'), completed()));
        const { body, chunks } = await generate({ genConfig: { responseSchema: { type: 'object', properties: { mood: text, summary: text }, required: ['summary'] } } });
        assert.deepEqual(body.text.format.schema, {
            type: 'object', properties: { mood: { anyOf: [text, { type: 'null' }] }, summary: text }, additionalProperties: false, required: ['mood', 'summary']
        });
        assert.equal(chunks.filter(c => !c.thought).map(c => c.text ?? '').join(''), '{"summary":"x"}');
    });

    it('sends no text format when tools are sent too, and leaves the text alone', async () => {
        const schema = { ...SCHEMA, required: [] };
        const sent = '{"mood":null}';
        respondWith(sse(textDelta(sent), completed()));
        const { body, chunks } = await generate({ genConfig: { responseSchema: schema, tools: [TOOL] } });
        assert.equal('text' in body, false);
        assert.equal(chunks.filter(c => !c.thought).map(c => c.text ?? '').join(''), sent);
    });
});

describe('OpenAIResponsesProvider reasoning', () => {
    async function reasoningFor(modelId, thinkingLevel) {
        const settings = thinkingLevel === undefined ? {} : { thinkingLevel };
        return (await generate({ config: providerConfig({ modelId }, settings) })).body.reasoning;
    }

    it('sends an allowed effort as is, with summaries', async () => {
        assert.deepEqual(await reasoningFor('gpt-6.2-sol', 'max'), { effort: 'max', summary: 'auto' });
        assert.deepEqual(await reasoningFor('gpt-6.2-astra', 'LOW'), { effort: 'low', summary: 'auto' });
    });

    it('sends the nearest allowed effort for one the model does not take, the lower one at equal distance', async () => {
        assert.deepEqual(await reasoningFor('gpt-6.2-sol', 'minimal'), { effort: 'low', summary: 'auto' });
        assert.deepEqual(await reasoningFor('gpt-6.2-sol', 'none'), { effort: 'low', summary: 'auto' });
        assert.deepEqual(await reasoningFor('gpt-6.1-terra', 'minimal'), { effort: 'none' });
    });

    it('leaves the effort to the API when none is set, and still asks a listed model for summaries', async () => {
        for (const level of [undefined, '', 'turbo']) {
            assert.deepEqual(await reasoningFor('gpt-6.2-sol', level), { summary: 'auto' }, String(level));
        }
    });

    it('sends none without summaries', async () => {
        assert.deepEqual(await reasoningFor('gpt-6-luna', 'none'), { effort: 'none' });
    });

    it('sends the stored effort to an unlisted id as is, and no reasoning when none is set', async () => {
        assert.deepEqual(await reasoningFor('gpt-7-preview', 'minimal'), { effort: 'minimal', summary: 'auto' });
        assert.deepEqual(await reasoningFor('gpt-7-preview', 'none'), { effort: 'none' });
        assert.equal(await reasoningFor('gpt-4.1', undefined), undefined);
    });
});

describe('OpenAIResponsesProvider sampling', () => {
    const sampling = { temperature: 0.7 };
    const topP = { topP: 0.9 };

    async function sampled(modelId, thinkingLevel, genConfig = {}) {
        const settings = { ...topP, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
        const { body } = await generate({ config: providerConfig({ modelId, ...sampling }, settings), genConfig });
        return { temperature: body.temperature, top_p: body.top_p };
    }

    it('sends temperature and top_p when the effort sent is none', async () => {
        assert.deepEqual(await sampled('gpt-6.1-terra', 'none'), { temperature: 0.7, top_p: 0.9 });
    });

    it('sends temperature and top_p to an unlisted id without an effort', async () => {
        assert.deepEqual(await sampled('gpt-4.1', undefined), { temperature: 0.7, top_p: 0.9 });
    });

    it('sends neither to a listed model that reasons, with or without a stored effort', async () => {
        assert.deepEqual(await sampled('gpt-6.2-sol', 'low'), { temperature: undefined, top_p: undefined });
        assert.deepEqual(await sampled('gpt-6.1-terra', undefined), { temperature: undefined, top_p: undefined });
    });

    it('sends neither to an unlisted id with an effort other than none', async () => {
        assert.deepEqual(await sampled('gpt-7-preview', 'high'), { temperature: undefined, top_p: undefined });
    });

    it('takes the request temperature before the profile one', async () => {
        assert.deepEqual(await sampled('gpt-6-luna', 'none', { temperature: 0.2 }), { temperature: 0.2, top_p: 0.9 });
    });

    it('exports the rule the settings form follows', () => {
        assert.deepEqual(
            resolveOpenAIResponsesReasoning({ modelId: 'gpt-6.1-terra', additionalSettings: { thinkingLevel: 'none' } }),
            { effort: 'none', summary: false, sampling: true }
        );
        assert.deepEqual(resolveOpenAIResponsesReasoning({}), { effort: undefined, summary: true, sampling: false });
    });
});

describe('OpenAIResponsesProvider configuration and capabilities', () => {
    it('is configured only with a non-blank API key', () => {
        const provider = new OpenAIResponsesProvider();
        assert.equal(provider.isConfigured({ apiKey: 'test-key' }), true);
        assert.equal(provider.isConfigured({ apiKey: '  ', baseUrl: BASE_URL }), false);
        assert.equal(provider.isConfigured({ baseUrl: BASE_URL }), false);
    });

    it('reports native tool calls unless the profile turns them off', () => {
        const expected = {
            supportsContextCaching: false,
            supportsThinking: true,
            supportsStructuredOutput: true,
            isLocalProvider: false,
            supportsSpeedMetrics: false,
            supportsImageInput: true,
            supportsNativeToolCalls: true,
            supportsParallelToolCalls: true
        };
        const provider = new OpenAIResponsesProvider();
        assert.deepEqual(provider.getCapabilities(), expected);
        assert.deepEqual(provider.getCapabilities({ additionalSettings: { supportsNativeToolCalls: false, enableCache: true } }),
            { ...expected, supportsNativeToolCalls: false, supportsParallelToolCalls: false });
    });

    it('names itself and its settings component', () => {
        const provider = new OpenAIResponsesProvider();
        assert.equal(provider.providerName, 'openai-responses');
        assert.equal(provider.settingsComponentId, 'openai-responses-settings');
    });

    it('estimates a token for each CJK character and for every four others, tool calls and results included', async () => {
        const estimate = (...parts) => new OpenAIResponsesProvider().countTokens({}, 'gpt-6.2-sol', [{ role: 'user', parts }]);
        assert.equal(await estimate({ text: 'x'.repeat(9) }), 3);
        assert.equal(await estimate({ text: '燈塔、かぎ，열쇠！' }), 9);
        assert.equal(await estimate({ text: 'ラーメン・' }), 5);
        assert.equal(await estimate({ text: 'маяк' }), 1);
        assert.equal(await estimate({ functionCall: { name: 'look', args: { at: '門' } } }), 5);
        assert.equal(await estimate({ functionResponse: { name: 'look', response: { seen: 'x'.repeat(29) } } }), 10);
    });

    it('probes {baseUrl}/models with the API key', async () => {
        let seen;
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (input, init = {}) => {
            seen = { url: String(input), headers: init.headers };
            return Response.json({ data: [{ id: 'gpt-6.2-sol' }] });
        };
        try {
            const result = await new OpenAIResponsesProvider().probe(providerConfig());
            assert.deepEqual(result, { ok: true, models: [{ id: 'gpt-6.2-sol' }] });
            assert.deepEqual(seen, { url: `${BASE_URL}/models`, headers: { Authorization: 'Bearer test-key' } });
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});
