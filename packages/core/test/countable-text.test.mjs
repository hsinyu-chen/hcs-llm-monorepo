import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countableText } from '../dist/index.js';

describe('countableText', () => {
    it('joins texts, tool calls with their arguments, and tool results', () => {
        const contents = [
            { role: 'user', parts: [{ text: 'Look around' }] },
            { role: 'model', parts: [{ text: 'I look.' }, { functionCall: { id: 'c1', name: 'look', args: { at: '門' } } }, { functionCall: { name: 'wait' } }] },
            { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'look', response: { seen: 'door' } } }, { functionResponse: { name: 'wait', response: 'ok' } }] }
        ];
        assert.equal(countableText(contents), 'Look around\nI look.\nlook {"at":"門"}\nwait {}\n{"seen":"door"}\nok');
    });

    it('leaves out thinking and parts without text', () => {
        const contents = [{ role: 'model', parts: [{ text: 'Hmm', thought: true }, { text: '' }, { thoughtSignature: 'sig' }, { text: 'Yes' }] }];
        assert.equal(countableText(contents), 'Yes');
        assert.equal(countableText([]), '');
    });

    it('keeps a call that carries the signature of its thinking', () => {
        assert.equal(countableText([{ role: 'model', parts: [{ thoughtSignature: 'sig', functionCall: { name: 'look', args: {} } }] }]), 'look {}');
    });
});
