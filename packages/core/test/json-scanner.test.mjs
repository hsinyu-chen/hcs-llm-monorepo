import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { editText, JsonScanner } from '../dist/index.js';

const name = { type: 'string' };
const count = { type: 'integer' };
const SCHEMA = { type: 'object', properties: { name, parts: { type: 'array', items: { type: 'object', properties: { count } } } } };

function scan(...parts) {
    const scanner = new JsonScanner(SCHEMA);
    return parts.flatMap(part => [...scanner.scan(part)]);
}

const kinds = pieces => pieces.map(({ kind, raw }) => `${kind} ${raw}`);

describe('JsonScanner', () => {
    it('gives the text back piece by piece, wherever the parts are cut', () => {
        const text = String.raw`{ "name" : "a\"\u9673", "parts": [ {"count": -1.5e3}, {} ], "x": [true, null] } tail`;
        const whole = kinds(scan(text).slice(0, -1));
        for (let i = 0; i <= text.length; i++) {
            const pieces = scan(text.slice(0, i), text.slice(i));
            assert.equal(pieces.map(p => p.raw).join(''), text);
            assert.deepEqual(kinds(pieces.filter(p => p.kind !== 'rest')), whole.filter(k => !k.startsWith('rest')));
        }
    });

    it('tells where a member and a value begin and end', () => {
        assert.deepEqual(kinds(scan('{"a":1,"b":[null]}')), [
            'start {', 'member "', 'other a', 'other "', 'other :', 'start 1',
            'member ,', 'other "', 'other b', 'other "', 'other :', 'start [',
            'start n', 'other u', 'other l', 'end l', 'end ]', 'end }'
        ]);
    });

    it('names the object, the key and the place in the schema of a value', () => {
        const starts = scan(String.raw`{"n\u0061me": "x", "parts": [{"count": 2}]}`).filter(p => p.kind === 'start');
        const [root, first, list, element, number] = starts;
        assert.deepEqual(root.place.nodes, [SCHEMA]);
        assert.equal(root.owner, undefined);
        assert.equal(first.owner.key, 'name');
        assert.deepEqual(first.owner.place.nodes, [SCHEMA]);
        assert.deepEqual(first.place.nodes, [name]);
        assert.equal(list.owner.key, 'parts');
        assert.equal(element.owner, undefined);
        assert.deepEqual(number.place.nodes, [count]);
    });

    it('decodes string values, an escape once it is complete', () => {
        const pieces = scan(String.raw`{"name": "a\n\u9673"}`).filter(p => p.kind === 'text');
        assert.deepEqual(pieces.map(p => p.decoded), ['a', '', '\n', '', '', '', '', '', '陳']);
    });

    it('hands over the rest in one piece from the first character that is not JSON', () => {
        assert.deepEqual(kinds(scan('```json\n{}')), ['rest ```json\n{}']);
        assert.deepEqual(kinds(scan('{"a":nope}')).slice(-2), ['start n', 'rest ope}']);
        assert.deepEqual(kinds(scan(String.raw`{"a":"\u00g0"}`)).slice(-2), ['text 0', 'rest g0"}']);
        assert.deepEqual(kinds(scan('{} {"a":1}')).slice(-1), ['rest  {"a":1}']);
    });
});

describe('editText', () => {
    async function* fromArray(chunks) {
        yield* chunks;
    }

    /** Holds back the last character it has seen. */
    function lastHeld() {
        let held = '';
        return {
            push(text) {
                const all = held + text;
                held = all.slice(-1);
                return all.slice(0, -1);
            },
            flush() {
                return held;
            }
        };
    }

    async function collect(chunks) {
        const out = [];
        for await (const chunk of chunks) out.push(chunk);
        return out;
    }

    it('edits the text, keeps every chunk and everything else in it, and adds what is still held', async () => {
        const thought = { text: 'hm', thought: true };
        const usage = { usageMetadata: { prompt: 1, candidates: 1, cached: 0 } };
        const chunks = await collect(editText(fromArray([{ text: 'a', thoughtSignature: 's' }, thought, { text: 'bc' }, usage]), lastHeld()));
        assert.deepEqual(chunks, [{ text: '', thoughtSignature: 's' }, thought, { text: 'ab' }, usage, { text: 'c' }]);
        assert.equal(chunks[1], thought);
    });

    it('rethrows an input error without releasing held text', async () => {
        const boom = new Error('boom');
        async function* failing() {
            yield { text: 'ab' };
            throw boom;
        }
        const chunks = [];
        await assert.rejects(async () => {
            for await (const chunk of editText(failing(), lastHeld())) chunks.push(chunk);
        }, err => err === boom);
        assert.deepEqual(chunks, [{ text: 'a' }]);
    });
});
