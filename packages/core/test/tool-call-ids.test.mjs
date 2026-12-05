import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pairToolCallIds, withoutThoughtSignatures } from '../dist/index.js';

const call = (name, id) => ({ functionCall: { ...(id && { id }), name, args: {} } });
const result = (name, id) => ({ functionResponse: { ...(id && { id }), name, response: { ok: true } } });
const ids = content => content.parts.map(p => (p.functionCall ?? p.functionResponse)?.id);

describe('pairToolCallIds', () => {
    it('keeps the ids that are present', () => {
        const contents = [
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [call('look', 'fc_1')] },
            { role: 'user', parts: [result('look', 'fc_1')] }
        ];
        assert.deepEqual(pairToolCallIds(contents), contents);
    });

    it('numbers calls without an id by model message and position, and gives the results after them the same ids', () => {
        const contents = [
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [{ text: 'Looking.' }, call('look')] },
            { role: 'user', parts: [result('look')] },
            { role: 'model', parts: [call('walk')] },
            { role: 'user', parts: [result('walk'), { text: 'And?' }] }
        ];
        const paired = pairToolCallIds(contents);
        assert.deepEqual(paired.map(ids), [[undefined], [undefined, 'call_0_0'], ['call_0_0'], ['call_1_0'], ['call_1_0', undefined]]);
        assert.equal(paired[1].parts[0], contents[1].parts[0]);
    });

    it('pairs two parallel calls with their results in order', () => {
        const paired = pairToolCallIds([
            { role: 'model', parts: [call('look'), call('walk')] },
            { role: 'user', parts: [result('look'), result('walk')] }
        ]);
        assert.deepEqual(paired.map(ids), [['call_0_0', 'call_0_1'], ['call_0_0', 'call_0_1']]);
    });

    it('leaves a call without a result unanswered when there are fewer results than calls', () => {
        const paired = pairToolCallIds([
            { role: 'model', parts: [call('look'), call('walk')] },
            { role: 'user', parts: [result('look')] }
        ]);
        assert.deepEqual(paired.map(ids), [['call_0_0', 'call_0_1'], ['call_0_0']]);
    });

    it('pairs results without an id only with calls no result answers by id', () => {
        const paired = pairToolCallIds([
            { role: 'model', parts: [call('look', 'fc_1'), call('walk')] },
            { role: 'user', parts: [result('look', 'fc_1'), result('walk'), result('extra')] }
        ]);
        assert.deepEqual(paired.map(ids), [['fc_1', 'call_0_1'], ['fc_1', 'call_0_1', undefined]]);
    });

    it('pairs nothing in a message that does not follow the calls directly', () => {
        const paired = pairToolCallIds([
            { role: 'model', parts: [call('look')] },
            { role: 'model', parts: [{ text: 'More.' }] },
            { role: 'user', parts: [result('look')] }
        ]);
        assert.deepEqual(paired.map(ids), [['call_0_0'], [undefined], [undefined]]);
    });

    it('does not change the messages it is given', () => {
        const contents = [
            { role: 'model', parts: [call('look')] },
            { role: 'user', parts: [result('look')] }
        ];
        const before = structuredClone(contents);
        pairToolCallIds(contents);
        assert.deepEqual(contents, before);
    });
});

describe('withoutThoughtSignatures', () => {
    it('drops every signature and keeps the rest of each part, without touching the input', () => {
        const contents = [{ role: 'model', parts: [{ text: 'Hi', thoughtSignature: 'sig' }, { ...call('look'), thoughtSignature: 'x:sig' }] }];
        const before = structuredClone(contents);
        assert.deepEqual(withoutThoughtSignatures(contents), [{ role: 'model', parts: [{ text: 'Hi' }, call('look')] }]);
        assert.deepEqual(contents, before);
    });
});
