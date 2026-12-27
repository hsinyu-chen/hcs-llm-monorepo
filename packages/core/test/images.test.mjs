import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertImagesSendable, countableParts, countableText, imageDataUrl, textsAndImages, toChatMessages } from '../dist/index.js';

const PNG = { mimeType: 'image/png', data: 'UE5H' };
const JPEG = { mimeType: 'image/jpeg', data: 'SlBH' };
const png = { type: 'image_url', image_url: { url: 'data:image/png;base64,UE5H' } };
const jpeg = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,SlBH' } };

describe('assertImagesSendable', () => {
    it('takes images that stand alone in the parts of user messages', () => {
        assertImagesSendable([{ role: 'user', parts: [{ text: 'Look' }, { image: PNG }, { image: JPEG, text: undefined }] }, { role: 'model', parts: [{ text: 'Seen' }] }]);
        assertImagesSendable([]);
    });

    it('throws for an image in a model or system message', () => {
        for (const role of ['model', 'system']) {
            assert.throws(() => assertImagesSendable([{ role, parts: [{ image: PNG }] }]), new RegExp(`not in a ${role} message`));
        }
    });

    it('throws for an image that shares its part, an empty text included', () => {
        for (const other of [{ text: 'Look' }, { text: '' }, { thought: true }, { functionResponse: { name: 'look', response: {} } }]) {
            assert.throws(() => assertImagesSendable([{ role: 'user', parts: [{ image: PNG, ...other }] }]), /part of its own/, JSON.stringify(other));
        }
    });
});

describe('textsAndImages', () => {
    it('keeps the order and joins neighbouring texts by a line break', () => {
        const parts = [{ text: 'A' }, { text: 'B' }, { image: PNG }, { text: '' }, { image: JPEG }, { functionResponse: { name: 'look', response: {} } }, { text: 'C' }];
        assert.deepEqual(textsAndImages(parts), ['A\nB', PNG, JPEG, 'C']);
        assert.deepEqual(textsAndImages([]), []);
    });
});

describe('countableParts and countableText', () => {
    const contents = [{ role: 'user', parts: [{ text: 'Look' }, { image: PNG }] }, { role: 'model', parts: [{ text: 'Seen' }] }, { role: 'user', parts: [{ image: JPEG }] }];

    it('gives the text and the images of all messages', () => {
        assert.deepEqual(countableParts(contents), { text: 'Look\nSeen', images: [PNG, JPEG] });
        assert.deepEqual(countableParts([]), { text: '', images: [] });
    });

    it('throws for an image that cannot be sent', () => {
        for (const contents of [[{ role: 'model', parts: [{ image: PNG }] }], [{ role: 'user', parts: [{ text: 'Look', image: PNG }] }]]) {
            assert.throws(() => countableParts(contents), /An image/);
        }
    });

    it('refuses to give a text alone when there is an image', () => {
        assert.throws(() => countableText(contents), /cannot count the tokens of an image/);
    });
});

describe('toChatMessages', () => {
    it('writes a user message with an image as a list in the order of its parts', () => {
        const contents = [{ role: 'user', parts: [{ text: 'First:' }, { image: PNG }, { text: 'Second:' }, { image: JPEG }, { text: 'Compare.' }, { text: 'Be brief.' }] }];
        assert.deepEqual(toChatMessages('', contents), [{
            role: 'user', content: [{ type: 'text', text: 'First:' }, png, { type: 'text', text: 'Second:' }, jpeg, { type: 'text', text: 'Compare.\nBe brief.' }]
        }]);
        assert.deepEqual(toChatMessages('', [{ role: 'user', parts: [{ image: PNG }] }]), [{ role: 'user', content: [png] }]);
    });

    it('keeps the images of earlier turns, and writes a message without one as a string', () => {
        const contents = [
            { role: 'user', parts: [{ image: PNG }, { text: 'What is it?' }] },
            { role: 'model', parts: [{ text: 'Hmm', thought: true }, { text: 'A map.' }] },
            { role: 'user', parts: [{ text: 'Sure?' }, { text: 'Look again.' }] }
        ];
        assert.deepEqual(toChatMessages('Be brief.', contents), [
            { role: 'system', content: 'Be brief.' },
            { role: 'user', content: [png, { type: 'text', text: 'What is it?' }] },
            { role: 'assistant', content: 'A map.' },
            { role: 'user', content: 'Sure?\nLook again.' }
        ]);
    });

    it('puts tool results before the image of the same message', () => {
        const contents = [
            { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'look', args: {} } }] },
            { role: 'user', parts: [{ image: PNG }, { functionResponse: { id: 'c1', name: 'look', response: 'ok' } }] }
        ];
        assert.deepEqual(toChatMessages('', contents).slice(1), [{ role: 'tool', tool_call_id: 'c1', content: 'ok' }, { role: 'user', content: [png] }]);
    });

    it('throws for an image that cannot be sent', () => {
        assert.throws(() => toChatMessages('', [{ role: 'model', parts: [{ image: PNG }] }]), /user message/);
    });
});

describe('imageDataUrl', () => {
    it('writes the type and the data', () => {
        assert.equal(imageDataUrl({ mimeType: 'image/webp', data: 'V0VC' }), 'data:image/webp;base64,V0VC');
    });
});
