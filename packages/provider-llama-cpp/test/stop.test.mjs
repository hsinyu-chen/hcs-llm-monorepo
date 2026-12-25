import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LlamaCppProvider } from '../dist/index.js';

const CONFIG = { baseUrl: 'http://hung.test', modelId: 'm' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];
const REASON = new Error('stopped');

let originalFetch;
let requests;
/** Answers of the paths that do not hang, by path. */
let answers;
/** Lets a hung path answer. */
let release;

beforeEach(() => {
    LlamaCppProvider.invalidatePropsCache();
    originalFetch = globalThis.fetch;
    requests = [];
    release = {};
    answers = { '/props': {}, '/tokenize': { tokens: [1] } };
    globalThis.fetch = (input) => {
        const { pathname } = new URL(String(input));
        requests.push(pathname);
        if (answers[pathname]) return Promise.resolve(Response.json(answers[pathname]));
        return new Promise(resolve => { release[pathname] = body => resolve(Response.json(body)); });
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

const provider = new LlamaCppProvider();
const METHODS = {
    generateContentStream: signal => provider.generateContentStream(CONFIG, CONTENTS, 'System', { signal }).next(),
    getNextTokenCandidates: signal => provider.getNextTokenCandidates(CONFIG, CONTENTS, 'System', { topN: 1, signal })
};

async function requested(path, times = 1) {
    while (requests.filter(p => p === path).length < times) await new Promise(resolve => setImmediate(resolve));
}

describe('LlamaCppProvider stopped while the server does not answer', { timeout: 5_000 }, () => {
    for (const [name, call] of Object.entries(METHODS)) {
        it(`${name} rejects at once during /props and sends nothing more`, async () => {
            delete answers['/props'];
            const controller = new AbortController();
            const run = call(controller.signal);
            await requested('/props');
            controller.abort(REASON);
            await assert.rejects(run, e => e === REASON);

            // The request goes on for whoever else waits for it.
            const other = provider.getAvailableModels(CONFIG);
            release['/props']({ model_alias: 'loaded' });
            assert.equal((await other)[0].id, 'loaded');
            assert.deepEqual(requests, ['/props']);
        });

        it(`${name} sends nothing for a signal that is already aborted`, async () => {
            await assert.rejects(call(AbortSignal.abort(REASON)), e => e === REASON);
            assert.deepEqual(requests, []);
        });
    }

    it('rejects at once during /tokenize, first or queued, and sends no chat request', async () => {
        delete answers['/tokenize'];
        const controller = new AbortController();
        const runs = [METHODS.generateContentStream(controller.signal), METHODS.generateContentStream(controller.signal)];
        await requested('/tokenize');
        controller.abort(REASON);
        for (const run of runs) await assert.rejects(run, e => e === REASON);
        assert.deepEqual(requests, ['/props', '/tokenize']);

        release['/tokenize']({ tokens: [1] });
        await requested('/tokenize', 2);
        release['/tokenize']({ tokens: [1] });
        answers['/tokenize'] = { tokens: [1, 2] };
        assert.equal(await provider.countTokens(CONFIG, 'm', CONTENTS), 2);
    });
});
