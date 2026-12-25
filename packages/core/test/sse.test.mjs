import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readSseData, readSseJson } from '../dist/index.js';

const encoder = new TextEncoder();

function streamOf(...pieces) {
    return new ReadableStream({
        start(controller) {
            for (const piece of pieces) controller.enqueue(encoder.encode(piece));
            controller.close();
        }
    });
}

async function collect(body, read = readSseData) {
    const out = [];
    for await (const payload of read(body)) out.push(payload);
    return out;
}

describe('readSseData', () => {
    it('cancels the body when the caller stops early, and leaves it unlocked', async () => {
        for (const read of [readSseData, readSseJson]) {
            let cancelled = false;
            const body = new ReadableStream({
                start: controller => controller.enqueue(encoder.encode('data: {"a":1}\n\ndata: {"b":2}\n\n')),
                cancel: () => { cancelled = true; }
            });
            for await (const _ of read(body)) break;
            assert.equal(cancelled, true);
            assert.equal(body.locked, false);
        }
    });

    it('passes on the error of the body', async () => {
        const failure = new Error('gone');
        const body = new ReadableStream({ start: controller => controller.error(failure) });
        await assert.rejects(collect(body), e => e === failure);
    });

    it('yields the payload of each data line', async () => {
        assert.deepEqual(await collect(streamOf('data: {"a":1}\n\ndata: {"b":2}\n\n')), ['{"a":1}', '{"b":2}']);
    });

    it('joins a line split across chunks, including inside a multi-byte character', async () => {
        const bytes = encoder.encode('data: {"t":"你好"}\n\n');
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(bytes.slice(0, 5));
                controller.enqueue(bytes.slice(5, 15));
                controller.enqueue(bytes.slice(15));
                controller.close();
            }
        });
        assert.deepEqual(await collect(body), ['{"t":"你好"}']);
    });

    it('skips blank lines, [DONE], event lines and comments', async () => {
        const body = streamOf('event: response.created\n', 'data: {"a":1}\n\n', ': keep-alive\n\n', '\r\n', 'data: [DONE]\n\n');
        assert.deepEqual(await collect(body), ['{"a":1}']);
    });

    it('reads a last line that has no trailing newline', async () => {
        assert.deepEqual(await collect(streamOf('data: {"a":1}\n\ndata: {"b":2}')), ['{"a":1}', '{"b":2}']);
    });

    it('releases the reader when the consumer stops early', async () => {
        const body = streamOf('data: 1\n\ndata: 2\n\n');
        for await (const _ of readSseData(body)) break;
        assert.equal(body.locked, false);
    });
});

describe('readSseJson', () => {
    const data = (...payloads) => streamOf(...payloads.map(p => `data: ${typeof p === 'string' ? p : JSON.stringify(p)}\n\n`));

    it('yields the object of each data line and skips what is not one', async () => {
        const body = data({ a: 1 }, '{not json', 'null', '7', '"text"', { b: 2 }, '[DONE]');
        assert.deepEqual(await collect(body, readSseJson), [{ a: 1 }, { b: 2 }]);
    });

    it('yields what came before an error, then throws the server\'s message with its code in parentheses', async () => {
        const body = data({ a: 1 }, { error: { code: 500, message: 'Compute error.', type: 'server_error' } }, { b: 2 });
        const seen = [];
        await assert.rejects(async () => { for await (const event of readSseJson(body)) seen.push(event); },
            { message: 'The server stopped the reply with an error (500): Compute error.' });
        assert.deepEqual(seen, [{ a: 1 }]);
        assert.equal(body.locked, false);
    });

    for (const [name, error, text] of [
        ['an error without a code', { code: null, message: 'Boom.' }, ': Boom.'],
        ['an error that is only a text', 'Boom.', ': Boom.'],
        ['an error without a message', { type: 'overloaded' }, ': {"type":"overloaded"}']
    ]) {
        it(`throws ${name}`, async () => {
            await assert.rejects(collect(data({ error }), readSseJson), { message: `The server stopped the reply with an error${text}` });
        });
    }

    it('puts an HTTP code of an error into status, and no other code', async () => {
        for (const [code, status] of [[500, 500], ['429', 429], [1302, undefined], ['rate_limit_exceeded', undefined], [null, undefined]]) {
            await assert.rejects(collect(data({ error: { code, message: 'Boom.' } }), readSseJson), e => e.status === status, String(code));
        }
    });

    it('takes an empty error field for no error', async () => {
        assert.deepEqual(await collect(data({ error: null }, { error: '' }), readSseJson), [{ error: null }, { error: '' }]);
    });
});
