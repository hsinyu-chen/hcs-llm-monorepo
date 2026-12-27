import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeProvider } from '../dist/index.js';
import { generate, providerConfig, requests, respondWith, TOOL } from './helpers.mjs';

const PNG = { mimeType: 'image/png', data: 'UE5H' };
const JPEG = { mimeType: 'image/jpeg', data: 'SlBH' };
const png = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } };
const jpeg = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SlBH' } };
const provider = new ClaudeProvider();

describe('ClaudeProvider images', () => {
    it('sends images and texts in the order of the parts, in every turn', async () => {
        const { body } = await generate({
            contents: [
                { role: 'user', parts: [{ text: 'First:' }, { image: PNG }, { text: 'Look.' }] },
                { role: 'model', parts: [{ text: 'Seen.' }] },
                { role: 'user', parts: [{ image: JPEG }] }
            ]
        });
        assert.deepEqual(body.messages, [
            { role: 'user', content: [{ type: 'text', text: 'First:' }, png, { type: 'text', text: 'Look.' }] },
            { role: 'assistant', content: [{ type: 'text', text: 'Seen.' }] },
            { role: 'user', content: [jpeg] }
        ]);
    });

    it('puts tool results before an image, and the cache mark on an image at the end', async () => {
        const { body } = await generate({
            contents: [
                { role: 'user', parts: [{ text: 'Go' }] },
                { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'look', args: {} } }] },
                { role: 'user', parts: [{ image: PNG }, { functionResponse: { id: 'c1', name: 'look', response: 'ok' } }] }
            ],
            genConfig: { tools: [TOOL] }
        });
        assert.deepEqual(body.messages.at(-1).content, [
            { type: 'tool_result', tool_use_id: 'c1', content: 'ok' },
            { ...png, cache_control: { type: 'ephemeral' } }
        ]);
    });

    it('rejects an image that cannot be sent without a request', async () => {
        for (const contents of [
            [{ role: 'system', parts: [{ image: PNG }] }],
            [{ role: 'user', parts: [{ text: 'Go' }] }, { role: 'model', parts: [{ image: PNG }] }],
            [{ role: 'user', parts: [{ text: 'Look', image: PNG }] }]
        ]) {
            await assert.rejects(generate({ contents }), /An image/);
            assert.equal(requests.length, 0);
        }
    });

    it('counts all images with the text as one message, and an image without text', async () => {
        respondWith(() => Response.json({ input_tokens: 9 }));
        const contents = [{ role: 'user', parts: [{ text: 'Look' }, { image: PNG }] }, { role: 'model', parts: [{ text: 'Seen' }, { functionCall: { name: 'look', args: {} } }] }];
        assert.equal(await provider.countTokens(providerConfig(), 'claude-opus-5-6', contents), 9);
        assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: [png, { type: 'text', text: 'Look\nSeen\nlook {}' }] }]);
        assert.equal(await provider.countTokens(providerConfig(), 'claude-opus-5-6', [{ role: 'user', parts: [{ text: ' ' }, { image: JPEG }] }]), 9);
        assert.deepEqual(requests[1].body.messages, [{ role: 'user', content: [jpeg] }]);
    });

    it('reports that its models take images', () => {
        assert.equal(provider.getCapabilities().supportsImageInput, true);
        assert.equal(provider.getCapabilities(providerConfig()).supportsImageInput, true);
    });
});
