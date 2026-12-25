import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { holdSdkLoad } from '../../../test-support/sdk-load.mjs';

const CONFIG = { apiKey: 'test-key', modelId: 'test-model' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];
const LOAD_ERROR = /The chunk is gone/;

const SDK_MODULE = new URL('../dist/sdk.js', import.meta.url).href;
const sdkLoad = holdSdkLoad(SDK_MODULE, '@google/genai');
after(() => sdkLoad.close());
const { GeminiProvider } = await import('../dist/index.js');
const provider = new GeminiProvider();

async function generate(signal) {
    for await (const _ of provider.generateContentStream(CONFIG, CONTENTS, '', { signal })) { /* drain */ }
}

// The tests share the one load of this process, so their order matters.
describe('GeminiProvider SDK load failure', { timeout: 10_000 }, () => {
    it('leaves no unhandled rejection when the load fails after a cancellation', async () => {
        const controller = new AbortController();
        const run = assert.rejects(generate(controller.signal), reason => reason === controller.signal.reason);
        await sdkLoad.started;
        controller.abort();
        await run;
        sdkLoad.finish('The chunk is gone');
        await assert.rejects(import(SDK_MODULE), LOAD_ERROR);
        // node:test fails the running test on an unhandled rejection, which is reported after this turn.
        await nextTurn();
    });

    it('rejects a generation, a token count and a cache creation with the load error', async () => {
        await assert.rejects(generate(), LOAD_ERROR);
        await assert.rejects(provider.countTokens(CONFIG, 'test-model', CONTENTS), LOAD_ERROR);
        await assert.rejects(provider.createCache(CONFIG, 'test-model', '', CONTENTS, 60), LOAD_ERROR);
    });

    it('answers the other cache calls as for any other failure', async () => {
        assert.equal(await provider.getCache(CONFIG, 'cachedContents/test'), null);
        assert.equal(await provider.updateCacheTTL(CONFIG, 'cachedContents/test', 60), null);
        assert.equal(await provider.deleteCache(CONFIG, 'cachedContents/test'), undefined);
        assert.equal(await provider.deleteAllCaches(CONFIG), 0);
    });
});
