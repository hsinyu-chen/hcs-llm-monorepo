import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeProvider } from '../dist/index.js';
import { answer, errorAnswer, generate, providerConfig, requests, respondWith, text } from './helpers.mjs';

const SCHEMA = { type: 'object', properties: { size: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['size'] };
const genConfig = { responseSchema: SCHEMA };
const tooLarge = errorAnswer(400, 'invalid_request_error', 'The compiled grammar is too large.');

describe('ClaudeProvider format that the API refuses', () => {
    it('asks for the format in the last message instead, and remembers it for the model and the schema', async () => {
        const provider = new ClaudeProvider();
        respondWith(tooLarge, answer('end_turn', text(0, '{"size":1}')));
        const first = await generate({ provider, genConfig });
        assert.equal(first.text, '{"size":1}');
        assert.equal(requests.length, 2);
        assert.ok(requests[0].body.output_config.format);
        assert.equal(requests[1].body.output_config, undefined);
        const blocks = requests[1].body.messages.at(-1).content;
        assert.equal(blocks[0].text, 'Hello');
        assert.match(blocks[1].text, /^Answer with one JSON value.*\n\{"type":"object"/);

        respondWith(answer('end_turn', text(0, '{"size":2}')));
        await generate({ provider, genConfig });
        assert.equal(requests.length, 1);
        assert.equal(requests[0].body.output_config, undefined);
        await generate({ provider, genConfig, config: providerConfig({ modelId: 'claude-opus-5-6' }) });
        assert.ok(requests[0].body.output_config.format);
        await generate({ provider, genConfig: { responseSchema: { ...SCHEMA, required: [] } } });
        assert.ok(requests[0].body.output_config.format);
    });

    it('keeps the thinking level in the second request', async () => {
        respondWith(tooLarge, answer('end_turn', text(0, '{}')));
        await generate({ genConfig, config: providerConfig({}, { thinkingLevel: 'low' }) });
        assert.deepEqual(requests[1].body.output_config, { effort: 'low' });
    });

    it('gives only the JSON value of such an answer, however it is cut', async () => {
        const value = '{"size":1,"tags":["a } b","\\"]"]}';
        for (const whole of [value, `Here is it:\n\`\`\`json\n${value}\n\`\`\`\nDone {really}.`, ` ${value} and more`]) {
            for (const size of [1, 7, whole.length]) {
                const pieces = whole.match(new RegExp(`[^]{1,${size}}`, 'g'));
                respondWith(tooLarge, answer('end_turn', text(0, ...pieces)));
                assert.equal((await generate({ genConfig })).text, value);
            }
        }
        respondWith(tooLarge, answer('end_turn', text(0, 'Fields [size, tags]:\n{"size":1}')));
        assert.equal((await generate({ genConfig })).text, '{"size":1}');
        respondWith(tooLarge, answer('end_turn', text(0, 'A {list}: [1,[2]] y')));
        assert.equal((await generate({ genConfig: { responseSchema: { type: 'array', items: { type: 'integer' } } } })).text, '[1,[2]]');
    });

    it('passes an answer without such a value on whole', async () => {
        respondWith(tooLarge, answer('end_turn', text(0, 'I cannot ', 'fill this in.')));
        assert.equal((await generate({ genConfig })).text, 'I cannot fill this in.');
    });

    it('passes text on that turns out not to be JSON after its beginning', async () => {
        respondWith(tooLarge, answer('end_turn', text(0, '{"size": oops}')));
        assert.equal((await generate({ genConfig })).text, '{"size": oops}');
    });

    it('reports why the second request is refused too, and remembers nothing', async () => {
        const provider = new ClaudeProvider();
        respondWith(tooLarge, errorAnswer(400, 'invalid_request_error', 'prompt is too long'));
        await assert.rejects(generate({ provider, genConfig }), /prompt is too long/);
        respondWith(answer('end_turn', text(0, '{}')));
        await generate({ provider, genConfig });
        assert.ok(requests[0].body.output_config.format);
    });

    it('reports another failure of the second request as it is', async () => {
        respondWith(tooLarge, errorAnswer(529, 'overloaded_error', 'Overloaded'));
        await assert.rejects(generate({ genConfig }), e => e.status === 529);
    });

    it('sends nothing twice for another kind of error', async () => {
        for (const refuse of [errorAnswer(429, 'rate_limit_error', 'Slow down'), errorAnswer(400, 'invalid_request_error', 'On hold', { error_code: 'organization_on_hold' })]) {
            respondWith(refuse);
            await assert.rejects(generate({ genConfig }));
            assert.equal(requests.length, 1);
        }
        respondWith(tooLarge);
        await assert.rejects(generate());
        assert.equal(requests.length, 1);
    });
});
