import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nearestLevel } from '../dist/index.js';

const ORDER = ['off', 'low', 'medium', 'high', 'max'];

describe('nearestLevel', () => {
    it('keeps an allowed level and moves another to the nearest, the lower one at equal distance', () => {
        assert.equal(nearestLevel(ORDER, 'high', ['low', 'high']), 'high');
        assert.equal(nearestLevel(ORDER, 'max', ['low', 'high']), 'high');
        assert.equal(nearestLevel(ORDER, 'medium', ['high', 'low']), 'low');
        assert.equal(nearestLevel(ORDER, 'off', ['max', 'medium']), 'medium');
    });

    it('skips a level that the order does not have', () => {
        assert.equal(nearestLevel(ORDER, 'low', ['extreme', 'max']), 'max');
        assert.equal(nearestLevel(ORDER, 'low', ['extreme']), undefined);
        assert.equal(nearestLevel(ORDER, 'low', []), undefined);
    });
});
