import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { holdSdkLoad } from '../../../test-support/sdk-load.mjs';

const CONFIG = { apiKey: 'test-key' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];

const SDK_MODULE = new URL('../dist/sdk.js', import.meta.url).href;
const sdkLoad = holdSdkLoad(SDK_MODULE, '@google/genai');
after(() => sdkLoad.close());
const { GeminiProvider } = await import('../dist/index.js');

let originalFetch;
let fetchCount;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchCount = 0;
    globalThis.fetch = async () => {
        fetchCount++;
        const answer = { candidates: [{ content: { role: 'model', parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] };
        return new Response(`data: ${JSON.stringify(answer)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

async function generate(config, signal) {
    let text = '';
    for await (const chunk of new GeminiProvider().generateContentStream(config, CONTENTS, '', { signal })) text += chunk.text ?? '';
    return text;
}

// The tests share the one load of this process, so their order matters.
describe('GeminiProvider SDK loading', { timeout: 10_000 }, () => {
    it('loads nothing for calls that do without the SDK', async () => {
        const provider = new GeminiProvider();
        assert.ok((await provider.getAvailableModels(CONFIG)).length > 0);
        assert.equal(provider.getCapabilities(CONFIG).supportsThinking, true);
        assert.equal(provider.isConfigured(CONFIG), true);
        assert.equal(await provider.countTokens(CONFIG, 'test-model', []), 0);
        await assert.rejects(generate({}), /API key is required/);
        const cancelled = AbortSignal.abort();
        await assert.rejects(generate(CONFIG, cancelled), reason => reason === cancelled.reason);
        await provider.probe(CONFIG);
        assert.equal(sdkLoad.sdkFiles(), 0);
    });

    it('rejects at once with the reason of a cancellation during the load, and sends nothing', async () => {
        const controller = new AbortController();
        const run = assert.rejects(generate(CONFIG, controller.signal), reason => reason === controller.signal.reason);
        await sdkLoad.started;
        controller.abort();
        await run;
        assert.equal(sdkLoad.sdkFiles(), 0);

        sdkLoad.finish();
        await import(SDK_MODULE);
        await nextTurn();
        assert.equal(fetchCount, 0);
    });

    it('sends the request once the SDK is loaded', async () => {
        assert.equal(await generate(CONFIG), 'Hi');
        assert.equal(fetchCount, 1);
        assert.ok(sdkLoad.sdkFiles() > 0);
    });
});
