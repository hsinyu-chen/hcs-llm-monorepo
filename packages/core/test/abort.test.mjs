import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { untilAborted } from '../dist/index.js';

const REASON = new Error('stopped');

describe('untilAborted', () => {
    it('settles as the work does, with or without a signal', async () => {
        for (const signal of [undefined, new AbortController().signal]) {
            assert.equal(await untilAborted(async () => 7, signal), 7);
            await assert.rejects(untilAborted(async () => { throw new Error('failed'); }, signal), /failed/);
        }
    });

    it('rejects with the reason as soon as the signal aborts', async () => {
        const controller = new AbortController();
        const waiting = untilAborted(() => new Promise(() => {}), controller.signal);
        controller.abort(REASON);
        await assert.rejects(waiting, e => e === REASON);
    });

    it('starts nothing for a signal that is already aborted', async () => {
        let started = false;
        await assert.rejects(untilAborted(async () => { started = true; }, AbortSignal.abort(REASON)), e => e === REASON);
        assert.equal(started, false);
    });

    it('leaves no unhandled rejection when the work fails after the abort', async () => {
        const controller = new AbortController();
        let fail;
        const waiting = untilAborted(() => new Promise((_, reject) => { fail = reject; }), controller.signal);
        controller.abort(REASON);
        await assert.rejects(waiting, e => e === REASON);
        fail(new Error('too late'));
        // node:test fails the running test on an unhandled rejection, which is reported after this turn.
        await nextTurn();
    });
});
