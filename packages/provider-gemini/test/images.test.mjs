import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../dist/index.js';

const PNG = { mimeType: 'image/png', data: 'UE5H' };
const CONFIG = { apiKey: 'test-key', modelId: 'gemini-3.8-flash' };
const CONTENTS = [
    { role: 'user', parts: [{ text: 'First:' }, { image: PNG }, { text: 'Look.' }] },
    { role: 'model', parts: [{ text: 'Seen.' }] },
    { role: 'user', parts: [{ text: 'Sure?' }] }
];
const SENT = [
    { role: 'user', parts: [{ text: 'First:' }, { inlineData: PNG }, { text: 'Look.' }] },
    { role: 'model', parts: [{ text: 'Seen.' }] },
    { role: 'user', parts: [{ text: 'Sure?' }] }
];
const provider = new GeminiProvider();

let originalFetch;
let bodies;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    bodies = [];
    globalThis.fetch = async (input, init = {}) => {
        bodies.push(JSON.parse(init.body));
        const url = String(input);
        if (url.endsWith(':countTokens')) return Response.json({ totalTokens: 260 });
        if (url.includes('/cachedContents')) return Response.json({ name: 'cachedContents/1' });
        return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

async function generate(contents) {
    for await (const chunk of provider.generateContentStream(CONFIG, contents, '', {})) void chunk;
}

describe('GeminiProvider images', () => {
    it('sends, counts and caches images as inline data in the order of the parts', async () => {
        await generate(CONTENTS);
        assert.equal(await provider.countTokens(CONFIG, CONFIG.modelId, CONTENTS), 260);
        await provider.createCache(CONFIG, CONFIG.modelId, 'Be brief.', CONTENTS, 60);
        assert.equal(bodies.length, 3);
        for (const body of bodies) assert.deepEqual(body.contents, SENT);
    });

    it('rejects an image that cannot be sent without a request', async () => {
        for (const contents of [[{ role: 'model', parts: [{ image: PNG }] }], [{ role: 'user', parts: [{ text: '', image: PNG }] }]]) {
            await assert.rejects(generate(contents), /An image/);
            await assert.rejects(provider.countTokens(CONFIG, CONFIG.modelId, contents), /An image/);
            await assert.rejects(provider.createCache(CONFIG, CONFIG.modelId, '', contents, 60), /An image/);
        }
        assert.equal(bodies.length, 0);
    });

    it('reports image input for the listed models and leaves it open for others', () => {
        assert.equal(provider.getCapabilities().supportsImageInput, true);
        assert.equal(provider.getCapabilities({ apiKey: 'test-key' }).supportsImageInput, true);
        for (const { id } of provider.getAvailableModels({})) assert.equal(provider.getCapabilities({ modelId: id }).supportsImageInput, true, id);
        assert.equal('supportsImageInput' in provider.getCapabilities({ modelId: 'some-model' }), false);
    });
});
