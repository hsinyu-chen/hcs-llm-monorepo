import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OPENAI_RESPONSES_MODEL_PRESETS, OpenAIResponsesProvider } from '../dist/index.js';
import { generate, providerConfig, requests } from './responses-helpers.mjs';

const PNG = { mimeType: 'image/png', data: 'UE5H' };
const png = { type: 'input_image', image_url: 'data:image/png;base64,UE5H' };
const provider = new OpenAIResponsesProvider();

describe('OpenAIResponsesProvider images', () => {
    it('sends images and texts in the order of the parts, in every turn', async () => {
        const { body } = await generate({
            contents: [
                { role: 'user', parts: [{ text: 'First:' }, { image: PNG }, { text: 'Look.' }, { text: 'Be brief.' }] },
                { role: 'model', parts: [{ text: 'Seen.' }] },
                { role: 'user', parts: [{ image: PNG }] }
            ]
        });
        assert.deepEqual(body.input, [
            { role: 'user', content: [{ type: 'input_text', text: 'First:' }, png, { type: 'input_text', text: 'Look.\nBe brief.' }] },
            { role: 'assistant', content: [{ type: 'output_text', text: 'Seen.' }] },
            { role: 'user', content: [png] }
        ]);
    });

    it('puts tool results before the image of the same message', async () => {
        const { body } = await generate({
            contents: [
                { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'look', args: {} } }] },
                { role: 'user', parts: [{ image: PNG }, { functionResponse: { id: 'c1', name: 'look', response: 'ok' } }] }
            ]
        });
        assert.deepEqual(body.input.slice(1), [{ type: 'function_call_output', call_id: 'c1', output: 'ok' }, { role: 'user', content: [png] }]);
    });

    it('rejects an image that cannot be sent without a request', async () => {
        await assert.rejects(generate({ contents: [{ role: 'system', parts: [{ image: PNG }] }] }), /user message/);
        assert.equal(requests.length, 0);
    });

    it('rejects a count of images, which it can only estimate for text', async () => {
        await assert.rejects(provider.countTokens(providerConfig(), 'gpt-6.2-sol', [{ role: 'user', parts: [{ image: PNG }] }]), /cannot count/);
    });

    it('reports image input for the listed models and leaves it open for others', () => {
        assert.equal(provider.getCapabilities().supportsImageInput, true);
        for (const { id } of OPENAI_RESPONSES_MODEL_PRESETS) assert.equal(provider.getCapabilities({ modelId: id }).supportsImageInput, true, id);
        assert.equal('supportsImageInput' in provider.getCapabilities({ modelId: 'some-model' }), false);
    });
});
