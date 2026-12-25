import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIProvider } from '../dist/index.js';

const USER_HELLO = [{ role: 'user', parts: [{ text: 'Hello' }] }];

let originalFetch;
let events;
let sentMessages;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_input, init) => {
        sentMessages = JSON.parse(init.body).messages;
        const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function start(contents = USER_HELLO, genConfig = {}) {
    return new OpenAIProvider().generateContentStream({ baseUrl: 'http://openai.test/v1', modelId: 'test-model' }, contents, '', genConfig);
}

async function generate(streamed, contents, genConfig) {
    events = streamed;
    const chunks = [];
    for await (const chunk of start(contents, genConfig)) chunks.push(chunk);
    return chunks;
}

const choice = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const toolCalls = (...tool_calls) => choice({ tool_calls });
const finish = reason => choice({}, reason);
const delta = (index, name, argumentsDelta) => ({ functionCallDelta: { index, name, argumentsDelta } });
const SERVER_ERROR = { error: { code: 500, message: 'Compute error.', type: 'server_error' } };
const SERVER_ERROR_THROWN = { message: 'The server stopped the reply with an error (500): Compute error.' };

describe('OpenAIProvider stream', () => {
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

    it('throws a refusal with the words of the model, after the finish reason and the usage', async () => {
        events = [choice({ role: 'assistant', content: '', refusal: 'I can\'t ' }), choice({ refusal: 'help with that.' }), finish('stop'), { choices: [], usage: { prompt_tokens: 9, completion_tokens: 6 } }];
        const chunks = [];
        await assert.rejects(async () => { for await (const chunk of start()) chunks.push(chunk); }, { name: 'LLMRefusalError', message: 'The model refused the request: I can\'t help with that.' });
        assert.deepEqual(chunks, [{ finishReason: 'stop' }, { usageMetadata: { prompt: 9, candidates: 6, cached: 0 } }]);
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
        assert.deepEqual(chunks, [
            { text: 'Hi' },
            { finishReason: 'stop' },
            { usageMetadata: { prompt: 3, candidates: 1, cached: 0 } }
        ]);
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

    it('logs nothing when the request fails or the caller aborts it', async (t) => {
        const logged = t.mock.method(console, 'error', () => {});
        globalThis.fetch = async (_input, init) => {
            init.signal?.throwIfAborted();
            return new Response('busy', { status: 503 });
        };
        await assert.rejects(start().next(), { status: 503, message: 'OpenAI API error (503): busy' });
        await assert.rejects(start(USER_HELLO, { signal: AbortSignal.abort() }).next(), { name: 'AbortError' });
        assert.equal(logged.mock.callCount(), 0);
    });
});

describe('OpenAIProvider history', () => {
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

describe('OpenAIProvider optional keys', () => {
    const text = { type: 'string' };
    const schema = { type: 'object', properties: { summary: text, mood: text }, required: ['summary'] };
    const answer = ['{"summary":"x","mo', 'od":nu', 'll}'].map(content => choice({ content }));

    it('gives an answer without the optional keys that came as null', async () => {
        const chunks = await generate([...answer, finish('stop')], undefined, { responseSchema: schema });
        assert.equal(chunks.map(c => c.text ?? '').join(''), '{"summary":"x"}');
        assert.equal(chunks.at(-1).finishReason, 'stop');
    });

    it('leaves the text alone when every key is required or no schema was sent', async () => {
        const sent = '{"summary":"x","mood":null}';
        const tool = { name: 'look', description: '', parameters: { type: 'object', properties: {} } };
        for (const genConfig of [{}, { responseSchema: { ...schema, required: ['summary', 'mood'] } }, { responseSchema: schema, tools: [tool] }]) {
            const chunks = await generate(answer, undefined, genConfig);
            assert.equal(chunks.map(c => c.text ?? '').join(''), sent);
        }
    });
});
