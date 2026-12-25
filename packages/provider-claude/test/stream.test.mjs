import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LLMRefusalError } from '@hcs/llm-core';
import { ClaudeProvider } from '../dist/index.js';
import { TOOL, answer, collect, errorAnswer, generate, messageDelta, messageStart, ping, providerConfig, requests, respondWith, sse, text, thinking, toolUse, USER_HELLO } from './helpers.mjs';

const visible = chunks => chunks.filter(c => Object.keys(c).length > 0);

/** The chunks of a generation up to the error it ends with. */
async function failing(options = {}) {
    const chunks = [];
    let error;
    try {
        for await (const chunk of new ClaudeProvider().generateContentStream(options.config ?? providerConfig(), USER_HELLO, '', options.genConfig ?? {})) chunks.push(chunk);
    } catch (e) {
        error = e;
    }
    assert.ok(error, 'the generation must fail');
    return { chunks: visible(chunks), error };
}

describe('ClaudeProvider stream', () => {
    it('streams thoughts and text, and ends with the usage', async () => {
        respondWith(answer('end_turn', thinking(0, 'Hm.', 'sig'), text(1, 'Hel', 'lo')));
        assert.deepEqual(visible((await generate()).chunks), [
            { text: 'Hm.', thought: true },
            { text: 'Hel' },
            { text: 'lo' },
            { usageMetadata: { prompt: 10, candidates: 4, cached: 0, cacheWriteSurcharge: 0 }, finishReason: 'stop' }
        ]);
    });

    it('gives an empty chunk for every event that shows only that the model is working', async () => {
        const events = [messageStart(), ping, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, ping, { type: 'an_event_of_the_future' }];
        respondWith(sse(...events, messageDelta('end_turn')));
        const { chunks } = await generate();
        assert.deepEqual(chunks.slice(0, events.length), events.map(() => ({})));
    });

    it('counts cached tokens into the prompt and the cost of writing the cache apart', async () => {
        const usage = {
            input_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 1400,
            cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 1000 }
        };
        respondWith(sse(messageStart(usage), ...text(0, 'Hi'), messageDelta('end_turn', 30)));
        const { chunks } = await generate();
        assert.deepEqual(chunks.at(-1).usageMetadata, { prompt: 6500, candidates: 30, cached: 5000, cacheWriteSurcharge: 1100 });
    });

    it('streams the arguments of a call and gives the whole call once the answer has ended', async () => {
        respondWith(answer('tool_use', text(0, 'Wait.'), toolUse(1, 'a', 'look', '{"at":', '"door"}'), toolUse(2, 'b', 'look')));
        assert.deepEqual(visible((await generate({ genConfig: { tools: [TOOL] } })).chunks).slice(0, -1), [
            { text: 'Wait.' },
            { functionCallDelta: { index: 0, name: 'look', argumentsDelta: '' } },
            { functionCallDelta: { index: 0, name: 'look', argumentsDelta: '{"at":' } },
            { functionCallDelta: { index: 0, name: 'look', argumentsDelta: '"door"}' } },
            { functionCallDelta: { index: 1, name: 'look', argumentsDelta: '' } },
            { functionCall: { id: 'a', name: 'look', args: { at: 'door' } } },
            { functionCall: { id: 'b', name: 'look', args: {} } }
        ]);
    });

    it('names a stop that is not the end of an answer as the API does, and gives no call then', async () => {
        for (const reason of ['max_tokens', 'model_context_window_exceeded']) {
            respondWith(answer(reason, toolUse(0, 'a', 'look', '{"at":')));
            const { chunks } = await generate({ genConfig: { tools: [TOOL] } });
            assert.equal(chunks.at(-1).finishReason, reason);
            assert.equal(chunks.some(c => c.functionCall), false);
        }
        respondWith(answer('stop_sequence', text(0, 'Hi')));
        assert.equal((await generate()).chunks.at(-1).finishReason, 'stop');
    });

    it('ends a refusal with its own error after the usage', async () => {
        const refused = details => sse(messageStart(), ...text(0, 'I'), messageDelta('refusal', 2, details));
        for (const [details, message] of [
            [{ category: 'cyber', explanation: 'This looks harmful.' }, 'Claude refused the request: This looks harmful.'],
            [{ category: 'cyber', explanation: null }, 'Claude refused the request: cyber'],
            [null, 'Claude refused the request.']
        ]) {
            respondWith(refused(details));
            const { chunks, error } = await failing();
            assert.ok(error instanceof LLMRefusalError);
            assert.equal(error.message, message);
            assert.equal(chunks.at(-1).usageMetadata.candidates, 2);
        }
    });

    it('fails for an answer that missed the format and for one that was cut off', async () => {
        respondWith(answer('schema_enforcement_failed', text(0, '{"a"')));
        assert.match((await failing()).error.message, /requested format/);
        for (const cut of ['', 'data: {"type":"content_block_del']) {
            respondWith(sse(messageStart(), ...text(0, 'Once upon')) + cut);
            assert.match((await failing()).error.message, /ended before the answer was complete/);
        }
    });

    it('reports an error inside the stream with the code of its type', async () => {
        for (const [type, status] of [['overloaded_error', 529], ['rate_limit_error', 429], ['some_new_error', undefined]]) {
            respondWith(sse(messageStart(), { type: 'error', error: { type, message: 'No room.' } }));
            const { error } = await failing();
            assert.equal(error.message, `Claude stream error (${type}): No room.`);
            assert.equal(error.status, status);
        }
    });

    it('reports an error answer with its code and body, without the key, and does not retry', async () => {
        respondWith(errorAnswer(529, 'overloaded_error', 'Overloaded for test-key'));
        const { error } = await failing();
        assert.equal(error.status, 529);
        assert.match(error.message, /^Claude API error \(529\): \{.*"Overloaded for •••"/);
        assert.equal(requests.length, 1);
    });

    it('does not report an account that forbids browsers as a wrong key', async () => {
        respondWith(errorAnswer(401, 'authentication_error', 'CORS requests are not allowed for this Organization because of its settings.'));
        const { error } = await failing();
        assert.equal(error.status, undefined);
        assert.match(error.message, /CORS requests are not allowed/);
        respondWith(errorAnswer(401, 'authentication_error', 'invalid x-api-key'));
        assert.equal((await failing()).error.status, 401);
    });

    it('passes the network error of the browser on', async () => {
        const cause = new TypeError('Failed to fetch');
        respondWith(() => { throw cause; });
        assert.equal((await failing()).error, cause);
    });

    it('stops with the reason of the signal, before and during the answer', async () => {
        const reason = new Error('stop');
        for (const respond of [
            (init, controller) => new Promise((_, reject) => {
                init.signal.addEventListener('abort', () => reject(init.signal.reason));
                controller.abort(reason);
            }),
            (init, controller) => new Response(new ReadableStream({
                start(stream) {
                    stream.enqueue(new TextEncoder().encode(sse(messageStart(), ...text(0, 'Hi'))));
                    init.signal.addEventListener('abort', () => stream.error(init.signal.reason));
                    setTimeout(() => controller.abort(reason), 10);
                }
            }))
        ]) {
            const controller = new AbortController();
            respondWith(init => respond(init, controller));
            const stream = new ClaudeProvider().generateContentStream(providerConfig(), USER_HELLO, '', { signal: controller.signal });
            await assert.rejects(collect(stream), e => e === reason);
        }
    });
});
