import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseToolArguments, toolResultPayload } from '../dist/index.js';

describe('parseToolArguments', () => {
    it('parses JSON arguments', () => {
        assert.deepEqual(parseToolArguments('{"at":"door","n":2}'), { at: 'door', n: 2 });
    });

    it('returns an empty object for empty arguments', () => {
        assert.deepEqual(parseToolArguments(''), {});
    });

    it('keeps text that is not JSON under _raw', () => {
        assert.deepEqual(parseToolArguments('{"at":'), { _raw: '{"at":' });
    });
});

describe('toolResultPayload', () => {
    it('sends the result id and its response as JSON', () => {
        assert.deepEqual(toolResultPayload({ id: 'call_1', name: 'look', response: { seen: 'door' } }), { callId: 'call_1', output: '{"seen":"door"}' });
    });

    it('sends a string response as is', () => {
        assert.deepEqual(toolResultPayload({ id: 'call_1', name: 'look', response: 'ok' }), { callId: 'call_1', output: 'ok' });
    });

    it('falls back to the tool name when the result has no id', () => {
        for (const id of [undefined, '']) {
            assert.equal(toolResultPayload({ id, name: 'look', response: {} }).callId, 'look', JSON.stringify(id));
        }
    });
});
