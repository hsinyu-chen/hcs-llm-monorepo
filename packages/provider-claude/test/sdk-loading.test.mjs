import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { answer, collect, providerConfig, requests, text, USER_HELLO, respondWith } from './helpers.mjs';
import { holdSdkLoad } from '../../../test-support/sdk-load.mjs';

const SDK_MODULE = new URL('../dist/sdk.js', import.meta.url).href;
const sdkLoad = holdSdkLoad(SDK_MODULE, '@anthropic-ai/sdk');
after(() => sdkLoad.close());
const { ClaudeProvider } = await import('../dist/index.js');
const provider = new ClaudeProvider();
const generate = (config, signal) => collect(provider.generateContentStream(config, USER_HELLO, '', { signal }));

// The tests share the one load of this process, so their order matters.
describe('ClaudeProvider SDK loading', { timeout: 10_000 }, () => {
    it('loads nothing for calls that do without the SDK', async () => {
        const config = providerConfig();
        assert.ok(provider.getAvailableModels(config).length > 0);
        assert.equal(await provider.countTokens(config, 'm', []), 0);
        await assert.rejects(generate({}), /API key is required/);
        const cancelled = AbortSignal.abort();
        await assert.rejects(generate(config, cancelled), reason => reason === cancelled.reason);
        await provider.probe(config);
        assert.equal(sdkLoad.sdkFiles(), 0);
    });

    it('stops at once while the SDK loads, and works once it has', async () => {
        const controller = new AbortController();
        requests.length = 0;
        const stopped = assert.rejects(generate(providerConfig(), controller.signal), reason => reason === controller.signal.reason);
        await sdkLoad.started;
        controller.abort();
        await stopped;
        assert.equal(requests.length, 0);
        sdkLoad.finish();
        await import(SDK_MODULE);
        await nextTurn();
        respondWith(answer('end_turn', text(0, 'Hi')));
        assert.ok((await generate(providerConfig())).some(c => c.text === 'Hi'));
    });
});
