import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readSseData } from '../dist/index.js';

const encoder = new TextEncoder();

function streamOf(...pieces) {
    return new ReadableStream({
        start(controller) {
            for (const piece of pieces) controller.enqueue(encoder.encode(piece));
            controller.close();
        }
    });
}

async function collect(body) {
    const out = [];
    for await (const payload of readSseData(body)) out.push(payload);
    return out;
}

describe('readSseData', () => {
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
