import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_URL, TOOL, USER_HELLO, generate, providerConfig, requests } from './helpers.mjs';

const ephemeral = { type: 'ephemeral' };
const SCHEMA = { type: 'object', properties: { size: { type: 'integer', minimum: 0, description: 'How big.' }, note: { type: 'string' } }, required: ['size'] };

describe('ClaudeProvider request', () => {
    it('sends a streamed message with the model limit and summarized adaptive thinking', async () => {
        const { request, body } = await generate();
        assert.equal(request.url, `${BASE_URL}/v1/messages`);
        assert.equal(request.headers['authorization'], 'Bearer test-key');
        assert.equal(request.headers['anthropic-version'], '2026-10-21');
        assert.equal(request.headers['anthropic-dangerous-direct-browser-access'], 'true');
        assert.deepEqual(body, {
            model: 'claude-sonnet-5-6',
            stream: true,
            max_tokens: 128000,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
            thinking: { type: 'adaptive', display: 'summarized' }
        });
    });

    it('takes the address with or without a slash and /v1, and the official one when it is blank', async () => {
        for (const baseUrl of [BASE_URL, `${BASE_URL}/`, `${BASE_URL}/v1`, `${BASE_URL}/v1/`]) {
            assert.equal((await generate({ config: providerConfig({ baseUrl }) })).request.url, `${BASE_URL}/v1/messages`);
        }
        assert.equal((await generate({ config: providerConfig({ baseUrl: ' ' }) })).request.url, 'https://api.anthropic.com/v1/messages');
    });

    it('keeps the system prompt in the cache for an hour, or five minutes when the profile says so', async () => {
        const system = async additional => (await generate({ system: 'Rules.', config: providerConfig({}, additional) })).body.system;
        assert.deepEqual(await system({}), [{ type: 'text', text: 'Rules.', cache_control: { ...ephemeral, ttl: '1h' } }]);
        assert.deepEqual(await system({ cacheTtl: '5m' }), [{ type: 'text', text: 'Rules.', cache_control: { ...ephemeral, ttl: '5m' } }]);
        assert.deepEqual(await system({ cacheTtl: 'forever' }), [{ type: 'text', text: 'Rules.', cache_control: { ...ephemeral, ttl: '1h' } }]);
    });

    it('sends tools and marks the last block of the messages for the next step of the loop', async () => {
        const { body } = await generate({ genConfig: { tools: [TOOL] }, contents: [{ role: 'user', parts: [{ text: 'One' }, { text: 'Two' }] }] });
        assert.deepEqual(body.tools, [{ name: 'look', description: 'Looks at a place.', input_schema: TOOL.parameters, eager_input_streaming: true }]);
        assert.equal(body.tool_choice, undefined);
        assert.deepEqual(body.messages[0].content, [{ type: 'text', text: 'One' }, { type: 'text', text: 'Two', cache_control: ephemeral }]);
    });

    it('allows one call at a time when the profile turns parallel calls off, and passes a tool config on', async () => {
        const config = providerConfig({}, { supportsParallelToolCalls: false });
        assert.deepEqual((await generate({ config, genConfig: { tools: [TOOL] } })).body.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
        assert.deepEqual((await generate({ config, genConfig: { tools: [TOOL], toolConfig: { type: 'none' } } })).body.tool_choice, { type: 'none' });
        assert.equal((await generate({ config })).body.tool_choice, undefined);
    });

    it('sends the answer schema closed, with a limit the API does not enforce as a description', async () => {
        const { body } = await generate({ genConfig: { responseSchema: SCHEMA } });
        assert.deepEqual(body.output_config, {
            format: {
                type: 'json_schema',
                schema: {
                    type: 'object',
                    properties: { size: { type: 'integer', description: '{minimum: 0}' }, note: { type: 'string' } },
                    additionalProperties: false,
                    required: ['size']
                }
            }
        });
        assert.equal((await generate({ genConfig: { responseSchema: SCHEMA, tools: [TOOL] } })).body.output_config, undefined);
    });

    it('sends the thinking level that the model allows', async () => {
        const sent = async (modelId, thinkingLevel) => {
            const { body } = await generate({ config: providerConfig({ modelId }, { thinkingLevel }) });
            return [body.thinking, body.output_config];
        };
        const adaptive = { type: 'adaptive', display: 'summarized' };
        assert.deepEqual(await sent('claude-sonnet-5-6', 'high'), [adaptive, { effort: 'high' }]);
        assert.deepEqual(await sent('claude-sonnet-5-6', 'none'), [adaptive, { effort: 'low' }]);
        assert.deepEqual(await sent('claude-haiku-5-5', 'none'), [{ type: 'disabled' }, undefined]);
        assert.deepEqual(await sent('claude-sonnet-5-6', 'nonsense'), [adaptive, undefined]);
        assert.deepEqual(await sent('claude-older-model', undefined), [undefined, undefined]);
        assert.deepEqual(await sent('claude-older-model', 'max'), [adaptive, { effort: 'max' }]);
    });

    it('takes max_tokens from the request, then the profile, then the model', async () => {
        const limit = async (config, genConfig) => (await generate({ config: providerConfig(config), genConfig })).body.max_tokens;
        assert.equal(await limit({ maxOutputTokens: 500 }, { maxOutputTokens: 90 }), 90);
        assert.equal(await limit({ maxOutputTokens: 500 }), 500);
        assert.equal(await limit({ maxOutputTokens: '' }), 128000);
        assert.equal(await limit({ modelId: 'claude-older-model' }), 64000);
    });

    it('never sends sampling settings', async () => {
        const { body } = await generate({ config: providerConfig({ temperature: 1, frequency_penalty: 1 }, { topP: 0.9, topK: 5 }), genConfig: { temperature: 0.5 } });
        for (const key of ['temperature', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty']) assert.equal(key in body, false, key);
    });

    it('needs a key before it sends anything', async () => {
        await assert.rejects(generate({ config: providerConfig({ apiKey: ' ' }), contents: USER_HELLO }), /API key is required/);
        assert.equal(requests.length, 0);
    });
});
