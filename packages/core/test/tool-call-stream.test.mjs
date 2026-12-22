import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addToolCallPiece } from '../dist/index.js';

function addAll(...pieces) {
    const calls = {};
    return { calls, deltas: pieces.map(piece => addToolCallPiece(calls, piece)) };
}

describe('addToolCallPiece', () => {
    it('returns the received piece with the name accumulated so far', () => {
        const { calls, deltas } = addAll(
            { index: 0, id: 'a', function: { name: 'look', arguments: '{"at"' } },
            { index: 0, function: { arguments: ':"door"}' } }
        );
        assert.deepEqual(deltas, [
            { index: 0, name: 'look', argumentsDelta: '{"at"' },
            { index: 0, name: 'look', argumentsDelta: ':"door"}' }
        ]);
        assert.deepEqual(calls[0], { position: 0, id: 'a', name: 'look', argsBuffer: '{"at":"door"}' });
    });

    it('returns an empty delta for a piece that carries only the name', () => {
        const { deltas } = addAll({ index: 0, function: { name: 'look' } }, { index: 0, function: { arguments: '{}' } });
        assert.deepEqual(deltas.map(d => d.argumentsDelta), ['', '{}']);
    });

    it('returns nothing before the name is known, then everything received so far', () => {
        const { deltas } = addAll(
            { index: 0, id: 'a' },
            { index: 0, function: { arguments: '{"at"' } },
            { index: 0, function: { name: 'look', arguments: ':"door"' } },
            { index: 0, function: { arguments: '}' } }
        );
        assert.deepEqual(deltas, [
            undefined,
            undefined,
            { index: 0, name: 'look', argumentsDelta: '{"at":"door"' },
            { index: 0, name: 'look', argumentsDelta: '}' }
        ]);
    });

    it('numbers calls from 0 whatever index the server starts at', () => {
        const { deltas } = addAll(
            { index: 1, function: { name: 'look' } },
            { index: 2, function: { name: 'walk' } },
            { index: 1, function: { arguments: '{}' } }
        );
        assert.deepEqual(deltas.map(d => d.index), [0, 1, 0]);
    });

    it('reads a piece without an index as the first call', () => {
        const { deltas } = addAll({ function: { name: 'look' } }, { function: { arguments: '{}' } });
        assert.deepEqual(deltas.map(d => d.index), [0, 0]);
    });
});
