import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LlamaCppProvider } from '../dist/index.js';

const USER_HELLO = [{ role: 'user', parts: [{ text: 'Hello' }] }];

let originalFetch;
let events;
let sentMessages;
let sentBody;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/props')) return Response.json({});
        if (!url.endsWith('/chat/completions')) throw new Error(`Unexpected fetch: ${url}`);
        sentBody = JSON.parse(init.body);
        sentMessages = sentBody.messages;
        const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    LlamaCppProvider.invalidatePropsCache();
});

function start(contents = USER_HELLO, genConfig = {}) {
    return new LlamaCppProvider().generateContentStream({ baseUrl: 'http://llama.test', modelId: 'test-model' }, contents, '', genConfig);
}

async function generate(streamed, contents) {
    events = streamed;
    const chunks = [];
    for await (const chunk of start(contents)) chunks.push(chunk);
    return chunks;
}

const choice = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const toolCalls = (...tool_calls) => choice({ tool_calls });
const finish = reason => choice({}, reason);
const delta = (index, name, argumentsDelta) => ({ functionCallDelta: { index, name, argumentsDelta } });
const SERVER_ERROR = { error: { code: 500, message: 'Compute error.', type: 'server_error' } };
const SERVER_ERROR_THROWN = { message: 'The server stopped the reply with an error (500): Compute error.' };

describe('LlamaCppProvider stream', () => {
    it('streams the pieces of one call, then the whole call and the finish reason', async () => {
        const chunks = await generate([
            toolCalls({ index: 0, id: 'a', type: 'function', function: { name: 'look', arguments: '' } }),
            toolCalls({ index: 0, function: { arguments: '{"at"' } }),
            toolCalls({ index: 0, function: { arguments: ':"door"}' } }),
            finish('tool_calls')
        ]);
        assert.deepEqual(chunks, [
            delta(0, 'look', ''),
            delta(0, 'look', '{"at"'),
            delta(0, 'look', ':"door"}'),
            { functionCall: { id: 'a', name: 'look', args: { at: 'door' } } },
            { finishReason: 'tool_calls' }
        ]);
    });

    it('tells interleaved parallel calls apart by index', async () => {
        const chunks = await generate([
            toolCalls(
                { index: 0, id: 'a', function: { name: 'look', arguments: '{"at"' } },
                { index: 1, id: 'b', function: { name: 'walk', arguments: '{"to"' } }
            ),
            toolCalls({ index: 1, function: { arguments: ':"hall"}' } }),
            toolCalls({ index: 0, function: { arguments: ':"door"}' } }),
            finish('tool_calls')
        ]);
        assert.deepEqual(chunks, [
            delta(0, 'look', '{"at"'),
            delta(1, 'walk', '{"to"'),
            delta(1, 'walk', ':"hall"}'),
            delta(0, 'look', ':"door"}'),
            { functionCall: { id: 'a', name: 'look', args: { at: 'door' } } },
            { functionCall: { id: 'b', name: 'walk', args: { to: 'hall' } } },
            { finishReason: 'tool_calls' }
        ]);
    });

    it('passes on stop after the text and before the usage', async () => {
        const chunks = await generate([
            choice({ content: 'Hi' }),
            finish('stop'),
            { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1 } }
        ]);
        assert.deepEqual(chunks.slice(0, 2), [{ text: 'Hi' }, { finishReason: 'stop' }]);
        assert.equal(chunks[2].usageMetadata.prompt, 3);
        assert.equal(chunks.length, 3);
    });

    it('passes on length after a half-written call', async () => {
        const chunks = await generate([
            toolCalls({ index: 0, id: 'a', function: { name: 'look', arguments: '{"at":"do' } }),
            finish('length')
        ]);
        assert.deepEqual(chunks, [
            delta(0, 'look', '{"at":"do'),
            { functionCall: { id: 'a', name: 'look', args: { _raw: '{"at":"do' } } },
            { finishReason: 'length' }
        ]);
    });

    it('sends the finish reason once when the server repeats it', async () => {
        const chunks = await generate([choice({ content: 'Hi' }, 'stop'), finish('stop')]);
        assert.deepEqual(chunks, [{ text: 'Hi' }, { finishReason: 'stop' }]);
    });

    it('still sends the whole call, without a finish reason, when the stream ends without one', async () => {
        const chunks = await generate([toolCalls({ index: 0, id: 'a', function: { name: 'look', arguments: '{}' } })]);
        assert.deepEqual(chunks, [delta(0, 'look', '{}'), { functionCall: { id: 'a', name: 'look', args: {} } }]);
    });

    it('throws an error sent inside the stream after passing on the text before it', async () => {
        const seen = [];
        events = [choice({ content: 'Once' }), SERVER_ERROR];
        await assert.rejects(async () => { for await (const chunk of start()) seen.push(chunk); }, SERVER_ERROR_THROWN);
        assert.deepEqual(seen, [{ text: 'Once' }]);
    });

    it('does not send a half-written call as a whole one when an error follows it', async () => {
        const seen = [];
        events = [toolCalls({ index: 0, id: 'a', function: { name: 'look', arguments: '{"at"' } }), SERVER_ERROR];
        await assert.rejects(async () => { for await (const chunk of start()) seen.push(chunk); }, SERVER_ERROR_THROWN);
        assert.deepEqual(seen, [delta(0, 'look', '{"at"')]);
    });
});

/** The `timings` of llama-server: `read` tokens of the prompt read so far, `cached` of them not counted; `written` tokens of the answer. */
const timings = ({ read, cached = 0, readSpeed, written = 0, speed = 0 }) => ({ cache_n: cached, prompt_n: read, prompt_per_second: readSpeed, predicted_n: written, predicted_per_second: speed });
const reading = (processed, cache, time_ms, total = 1000) => ({ total, cache, processed, time_ms });
const pickUsage = ({ usageMetadata: { prompt, candidates, cached, promptSpeed, completionSpeed } }) => ({ prompt, candidates, cached, promptSpeed, completionSpeed });

describe('LlamaCppProvider usage while it streams', () => {
    it('asks for the timings of every token', async () => {
        await generate([finish('stop')]);
        assert.equal(sentBody.timings_per_token, true);
    });

    it('puts the usage so far on the chunk of each token, without a chunk of its own', async () => {
        const chunks = await generate([
            { ...choice({ reasoning_content: 'Hm' }), timings: timings({ read: 400, cached: 600, readSpeed: 300, written: 1 }) },
            { ...choice({ content: 'Hi' }), timings: timings({ read: 400, cached: 600, readSpeed: 300, written: 2, speed: 25 }) },
            finish('stop'),
            { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 3 }, timings: timings({ read: 400, cached: 600, readSpeed: 300, written: 3, speed: 24 }) }
        ]);
        assert.deepEqual(chunks.map(({ usageMetadata, ...rest }) => rest), [{ text: 'Hm', thought: true }, { text: 'Hi' }, { finishReason: 'stop' }, {}]);
        const usage = { prompt: 1000, cached: 600, promptSpeed: 300 };
        assert.deepEqual(chunks.filter(c => c.usageMetadata).map(pickUsage), [
            { ...usage, candidates: 1, completionSpeed: 0 },
            { ...usage, candidates: 2, completionSpeed: 25 },
            { ...usage, candidates: 3, completionSpeed: 24 }
        ]);
    });

    it('puts the usage on the last chunk of an event that gives several', async () => {
        const chunks = await generate([{ ...choice({ content: 'Hi' }, 'stop'), timings: timings({ read: 3, readSpeed: 300, written: 1 }) }]);
        assert.deepEqual(chunks.map(c => [c.text, c.finishReason, c.usageMetadata?.candidates]), [['Hi', undefined, undefined], [undefined, 'stop', 1]]);
    });

    it('gives the length of the whole prompt while the server reads it', async () => {
        const [chunk] = await generate([{ ...choice({}), prompt_progress: reading(700, 600, 500), timings: timings({ read: 100, cached: 600, readSpeed: 200 }) }]);
        assert.deepEqual(pickUsage(chunk), { prompt: 1000, candidates: 0, cached: 600, promptSpeed: 200, completionSpeed: 0 });
        assert.equal(chunk.usageMetadata.promptProgress, 0.7);
    });

    it('works out the reading speed without the cached tokens when the server sends no timings', async () => {
        const [chunk] = await generate([{ ...choice({}), prompt_progress: reading(700, 600, 500) }]);
        assert.deepEqual(pickUsage(chunk), { prompt: 1000, candidates: 0, cached: 600, promptSpeed: 200, completionSpeed: undefined });
    });

    it('tells no reading speed until the server has read for a while, and that of a short prompt with its first token', async () => {
        const chunks = await generate([
            { ...choice({}), prompt_progress: reading(0, 0, 0), timings: timings({ read: 0, readSpeed: 0 }) },
            { ...choice({}), prompt_progress: reading(140, 0, 12), timings: timings({ read: 140, readSpeed: 11209 }) },
            { ...choice({}), prompt_progress: reading(700, 600, 12) },
            { ...choice({}), prompt_progress: reading(1000, 0, 4905), timings: timings({ read: 1000, readSpeed: 204 }) },
            { ...choice({ content: 'Hi' }), timings: timings({ read: 20, readSpeed: 400, written: 1 }) }
        ]);
        assert.deepEqual(chunks.map(c => c.usageMetadata.promptSpeed), [undefined, undefined, undefined, 204, 400]);
        assert.deepEqual(chunks.map(c => c.usageMetadata.promptProgress), [0, 0.14, 0.7, 1, undefined]);
    });
});

describe('LlamaCppProvider history', () => {
    it('leaves out a model turn with neither text nor tool calls and keeps the generated call ids', async () => {
        await generate([finish('stop')], [
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [{ text: 'Hmm', thought: true }] },
            { role: 'user', parts: [{ text: 'Go on' }] },
            { role: 'model', parts: [{ functionCall: { name: 'look', args: {} } }] },
            { role: 'user', parts: [{ functionResponse: { name: 'look', response: { ok: true } } }] }
        ]);
        assert.deepEqual(sentMessages, [
            { role: 'user', content: 'Go' },
            { role: 'user', content: 'Go on' },
            {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'call_1_0', type: 'function', function: { name: 'look', arguments: '{}' } }]
            },
            { role: 'tool', tool_call_id: 'call_1_0', content: '{"ok":true}' }
        ]);
    });
});
