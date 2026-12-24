import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toolCallCapabilities } from '../dist/index.js';

const resolve = (byDefault, native, parallel) => {
    const { supportsNativeToolCalls, supportsParallelToolCalls } = toolCallCapabilities(
        { additionalSettings: { supportsNativeToolCalls: native, supportsParallelToolCalls: parallel } }, byDefault
    );
    return [supportsNativeToolCalls, supportsParallelToolCalls];
};

describe('toolCallCapabilities', () => {
    it('is the default for a profile that sets nothing', () => {
        for (const config of [undefined, {}, { additionalSettings: {} }]) {
            assert.deepEqual(toolCallCapabilities(config, true), { supportsNativeToolCalls: true, supportsParallelToolCalls: true });
            assert.deepEqual(toolCallCapabilities(config, false), { supportsNativeToolCalls: false, supportsParallelToolCalls: false });
        }
    });

    it('takes the native setting over the default, and switches parallel calls on only where the default does', () => {
        assert.deepEqual(resolve(true, false), [false, false]);
        assert.deepEqual(resolve(true, true), [true, true]);
        assert.deepEqual(resolve(false, true), [true, false]);
    });

    it('takes the parallel setting as it is', () => {
        assert.deepEqual(resolve(true, undefined, false), [true, false]);
        assert.deepEqual(resolve(false, undefined, true), [false, true]);
        assert.deepEqual(resolve(false, true, true), [true, true]);
    });

    it('takes a value that is not a boolean for unset', () => {
        assert.deepEqual(resolve(true, 'false', null), [true, true]);
        assert.deepEqual(resolve(false, 'true', 1), [false, false]);
    });
});
