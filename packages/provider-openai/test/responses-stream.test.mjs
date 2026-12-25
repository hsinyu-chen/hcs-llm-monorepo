import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIResponsesProvider } from '../dist/index.js';
import {
    USER_HELLO, argumentsDelta, completed, functionCallAdded, functionCallDone, generate, providerConfig, reasoningDone, requests,
    respondWith, sse, textDelta
} from './responses-helpers.mjs';

const summaryDelta = delta => ({ type: 'response.reasoning_summary_text.delta', delta });
const callDelta = (index, name, argumentsDelta) => ({ functionCallDelta: { index, name, argumentsDelta } });
const FINISH = { usageMetadata: { prompt: 10, candidates: 4, cached: 6 }, finishReason: 'stop' };

describe('OpenAIResponsesProvider stream', () => {
    it('yields text, reasoning summaries as thoughts, then usage with a stop finish', async () => {
        respondWith(sse(summaryDelta('Thinking'), textDelta('Hel'), textDelta('lo'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks, [
            { text: 'Thinking', thought: true },
            { text: 'Hel' },
            { text: 'lo' },
            { usageMetadata: { prompt: 10, candidates: 4, cached: 6 }, finishReason: 'stop' }
        ]);
    });

    it('yields a function call with its call id and parsed arguments', async () => {
        respondWith(sse(functionCallDone('call_1', 'look', '{"at":"door"}'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks[0], { functionCall: { id: 'call_1', name: 'look', args: { at: 'door' } } });
    });

    it('streams the pieces of a call after a reasoning item from index 0 and keeps the signature for the whole call', async () => {
        respondWith(sse(
            { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', summary: [] } },
            reasoningDone('enc1'),
            functionCallAdded(1, 'call_1', 'look'),
            argumentsDelta(1, '{"at"'),
            argumentsDelta(1, ':"door"}'),
            functionCallDone('call_1', 'look', '{"at":"door"}'),
            completed()
        ));
        const { chunks } = await generate();
        assert.deepEqual(chunks, [
            callDelta(0, 'look', ''),
            callDelta(0, 'look', '{"at"'),
            callDelta(0, 'look', ':"door"}'),
            { functionCall: { id: 'call_1', name: 'look', args: { at: 'door' } }, thoughtSignature: 'openai-responses:enc1' },
            FINISH
        ]);
    });

    it('tells interleaved parallel calls apart by their own position', async () => {
        respondWith(sse(
            { type: 'response.output_item.added', output_index: 0, item: { type: 'message', role: 'assistant', content: [] } },
            functionCallAdded(1, 'call_1', 'look'),
            functionCallAdded(2, 'call_2', 'walk'),
            argumentsDelta(2, '{"to"'),
            argumentsDelta(1, '{"at":"door"}'),
            argumentsDelta(2, ':"hall"}'),
            functionCallDone('call_1', 'look', '{"at":"door"}'),
            functionCallDone('call_2', 'walk', '{"to":"hall"}'),
            completed()
        ));
        const { chunks } = await generate();
        assert.deepEqual(chunks, [
            callDelta(0, 'look', ''),
            callDelta(1, 'walk', ''),
            callDelta(1, 'walk', '{"to"'),
            callDelta(0, 'look', '{"at":"door"}'),
            callDelta(1, 'walk', ':"hall"}'),
            { functionCall: { id: 'call_1', name: 'look', args: { at: 'door' } } },
            { functionCall: { id: 'call_2', name: 'walk', args: { to: 'hall' } } },
            FINISH
        ]);
    });

    it('sends a half-written call and then the reason when the response is incomplete', async () => {
        respondWith(sse(
            functionCallAdded(0, 'call_1', 'look'),
            argumentsDelta(0, '{"at":"do'),
            functionCallDone('call_1', 'look', '{"at":"do'),
            { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }
        ));
        const { chunks } = await generate();
        assert.deepEqual(chunks, [
            callDelta(0, 'look', ''),
            callDelta(0, 'look', '{"at":"do'),
            { functionCall: { id: 'call_1', name: 'look', args: { _raw: '{"at":"do' } } },
            { usageMetadata: { prompt: 0, candidates: 0, cached: 0 }, finishReason: 'max_output_tokens' }
        ]);
    });

    it('keeps arguments that are not JSON under _raw', async () => {
        respondWith(sse(functionCallDone('call_1', 'look', '{"at":'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks[0].functionCall.args, { _raw: '{"at":' });
    });

    it('puts a reasoning item\'s marked signature on the next text chunk only', async () => {
        respondWith(sse(reasoningDone('enc1'), textDelta('A'), textDelta('B'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks.slice(0, 2), [{ text: 'A', thoughtSignature: 'openai-responses:enc1' }, { text: 'B' }]);
    });

    it('puts the signature on the first of parallel function calls only', async () => {
        respondWith(sse(reasoningDone('enc1'), functionCallDone('call_1', 'look', '{}'), functionCallDone('call_2', 'walk', '{}'), completed()));
        const { chunks } = await generate();
        assert.equal(chunks[0].thoughtSignature, 'openai-responses:enc1');
        assert.equal(chunks[1].thoughtSignature, undefined);
    });

    it('sends a signature with nothing after it on its own before the finish', async () => {
        respondWith(sse(textDelta('A'), reasoningDone('enc1'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks.slice(1), [
            { thought: true, text: '', thoughtSignature: 'openai-responses:enc1' },
            { usageMetadata: { prompt: 10, candidates: 4, cached: 6 }, finishReason: 'stop' }
        ]);
    });

    it('sends the earlier of two reasoning items in a row on its own', async () => {
        respondWith(sse(reasoningDone('enc1'), reasoningDone('enc2'), textDelta('A'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks.slice(0, 2), [
            { thought: true, text: '', thoughtSignature: 'openai-responses:enc1' },
            { text: 'A', thoughtSignature: 'openai-responses:enc2' }
        ]);
    });

    it('ignores a reasoning item without encrypted content', async () => {
        respondWith(sse({ type: 'response.output_item.done', item: { type: 'reasoning', summary: [] } }, textDelta('A'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks[0], { text: 'A' });
    });

    it('reports an incomplete response with its reason and usage', async () => {
        respondWith(sse(textDelta('A'), {
            type: 'response.incomplete',
            response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 5, output_tokens: 16 } }
        }));
        const { chunks } = await generate();
        assert.deepEqual(chunks.at(-1), { usageMetadata: { prompt: 5, candidates: 16, cached: 0 }, finishReason: 'max_output_tokens' });
    });

    it('throws the refusal text', async () => {
        respondWith(sse({ type: 'response.refusal.delta', delta: 'I can\'t ' }, { type: 'response.refusal.delta', delta: 'help with that.' }, completed()));
        await assert.rejects(generate(), err => err.message.includes('I can\'t help with that.'));
    });

    it('throws the code and message of a failed response', async () => {
        respondWith(sse({ type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'Boom.' } } }));
        await assert.rejects(generate(), err => err.message.includes('server_error') && err.message.includes('Boom.'));
    });

    it('throws the code and message of an error event', async () => {
        respondWith(sse({ type: 'error', code: 'rate_limit_exceeded', message: 'Slow down.' }));
        await assert.rejects(generate(), err => err.message.includes('rate_limit_exceeded') && err.message.includes('Slow down.'));
    });

    for (const [name, event] of [
        ['an error without an event type', { error: { code: 500, message: 'Compute error.' } }],
        ['an error event that nests its error', { type: 'error', error: { code: 500, message: 'Compute error.' } }]
    ]) {
        it(`throws ${name}`, async () => {
            respondWith(sse(textDelta('A'), event));
            await assert.rejects(generate(), { message: 'The server stopped the reply with an error (500): Compute error.' });
        });
    }

    it('puts an HTTP code of a reported failure into status, and no other code', async () => {
        for (const [code, status] of [['429', 429], ['rate_limit_exceeded', undefined]]) {
            for (const event of [{ type: 'error', code, message: 'Slow down.' }, { type: 'response.failed', response: { status: 'failed', error: { code, message: 'Slow down.' } } }]) {
                respondWith(sse(textDelta('A'), event));
                await assert.rejects(generate(), e => e.status === status && e.message.includes('Slow down.'), `${event.type} ${code}`);
            }
        }
    });

    it('throws the status and body of an HTTP error', async () => {
        respondWith(() => new Response('{"error":{"code":"invalid_encrypted_content"}}', { status: 400 }));
        await assert.rejects(generate(), { status: 400, message: 'OpenAI API error (400): {"error":{"code":"invalid_encrypted_content"}}' });
    });

    it('passes the signal to fetch and throws its reason once aborted mid-stream', async () => {
        respondWith(sse(textDelta('A'), textDelta('B'), completed()));
        const controller = new AbortController();
        const reason = new Error('stopped');
        const stream = new OpenAIResponsesProvider().generateContentStream(providerConfig(), USER_HELLO, '', { signal: controller.signal });
        assert.deepEqual((await stream.next()).value, { text: 'A' });
        assert.equal(requests[0].signal, controller.signal);
        controller.abort(reason);
        await assert.rejects(stream.next(), err => err === reason);
    });

    it('skips a data line that is not JSON', async () => {
        respondWith('data: {not json\n\n' + sse(textDelta('A'), completed()));
        const { chunks } = await generate();
        assert.deepEqual(chunks[0], { text: 'A' });
    });
});
