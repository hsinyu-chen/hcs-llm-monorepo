import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIResponsesProvider } from '../dist/index.js';
import { generate } from './responses-helpers.mjs';

const OWN = 'openai-responses:gAAAAABown';
const GEMINI = 'Q2lnQUJvbXBhc3M=';
const OTHER = 'other-provider:opaque';

const reasoning = encrypted => ({ type: 'reasoning', summary: [], encrypted_content: encrypted });
const assistant = text => ({ role: 'assistant', content: [{ type: 'output_text', text }] });
const user = text => ({ role: 'user', content: [{ type: 'input_text', text }] });

async function inputFor(contents, system = '') {
    return (await generate({ contents, system })).body.input;
}

describe('OpenAIResponsesProvider history', () => {
    it('merges the text parts of a user message into one input_text message', async () => {
        assert.deepEqual(await inputFor([{ role: 'user', parts: [{ text: 'One' }, { text: 'Two' }] }]), [user('One\nTwo')]);
    });

    it('sends a system message as a developer message', async () => {
        assert.deepEqual(await inputFor([{ role: 'system', parts: [{ text: 'Rules.' }] }, { role: 'user', parts: [{ text: 'Go' }] }]), [
            { role: 'developer', content: [{ type: 'input_text', text: 'Rules.' }] },
            user('Go')
        ]);
    });

    it('sends model text as an output_text assistant message without id or phase', async () => {
        assert.deepEqual(await inputFor([{ role: 'model', parts: [{ text: 'Hi.' }] }]), [assistant('Hi.')]);
    });

    it('sends function calls and their results, a result object as JSON and a string as is', async () => {
        const input = await inputFor([
            { role: 'model', parts: [{ functionCall: { id: 'call_a', name: 'look', args: { at: 'door' } } }, { functionCall: { id: 'call_b', name: 'walk', args: {} } }] },
            { role: 'user', parts: [{ functionResponse: { id: 'call_a', name: 'look', response: { seen: 'door' } } }, { functionResponse: { id: 'call_b', name: 'walk', response: 'ok' } }] }
        ]);
        assert.deepEqual(input, [
            { type: 'function_call', call_id: 'call_a', name: 'look', arguments: '{"at":"door"}' },
            { type: 'function_call', call_id: 'call_b', name: 'walk', arguments: '{}' },
            { type: 'function_call_output', call_id: 'call_a', output: '{"seen":"door"}' },
            { type: 'function_call_output', call_id: 'call_b', output: 'ok' }
        ]);
    });

    it('puts a reasoning item right before the text that carries its own signature', async () => {
        const input = await inputFor([{ role: 'model', parts: [{ text: 'Before.' }, { text: 'After.', thoughtSignature: OWN }] }]);
        assert.deepEqual(input, [assistant('Before.'), reasoning('gAAAAABown'), assistant('After.')]);
    });

    it('puts a reasoning item right before the first of two parallel calls only', async () => {
        const input = await inputFor([
            { role: 'model', parts: [
                { functionCall: { id: 'call_a', name: 'look', args: {} }, thoughtSignature: OWN },
                { functionCall: { id: 'call_b', name: 'walk', args: {} } }
            ] }
        ]);
        assert.deepEqual(input.map(i => i.type), ['reasoning', 'function_call', 'function_call']);
        assert.equal(input[0].encrypted_content, 'gAAAAABown');
    });

    it('sends a thought part as its reasoning item only, and nothing for a thought without its own signature', async () => {
        const input = await inputFor([{ role: 'model', parts: [
            { text: 'Summary.', thought: true, thoughtSignature: OWN },
            { text: 'Unsigned summary.', thought: true },
            { text: '', thought: true, thoughtSignature: OWN },
            { text: 'Answer.' }
        ] }]);
        assert.deepEqual(input, [reasoning('gAAAAABown'), reasoning('gAAAAABown'), assistant('Answer.')]);
    });

    it('sends no reasoning item for a Gemini signature or another provider\'s', async () => {
        const input = await inputFor([{ role: 'model', parts: [
            { text: 'Gemini.', thoughtSignature: GEMINI },
            { functionCall: { id: 'call_a', name: 'look', args: {} }, thoughtSignature: OTHER }
        ] }]);
        assert.deepEqual(input, [assistant('Gemini.'), { type: 'function_call', call_id: 'call_a', name: 'look', arguments: '{}' }]);
    });

    it('pairs calls and results without ids, as Gemini wrote them, by position', async () => {
        const input = await inputFor([
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [{ functionCall: { name: 'look', args: {} }, thoughtSignature: GEMINI }] },
            { role: 'user', parts: [{ functionResponse: { name: 'look', response: { ok: true } } }] }
        ]);
        assert.deepEqual(input.slice(1).map(i => i.call_id), ['call_0_0', 'call_0_0']);
    });

    it('sends the tool results of a user message before its text', async () => {
        const input = await inputFor([
            { role: 'model', parts: [{ functionCall: { id: 'call_a', name: 'look', args: {} } }] },
            { role: 'user', parts: [{ text: 'Also this.' }, { functionResponse: { id: 'call_a', name: 'look', response: 'ok' } }] }
        ]);
        assert.deepEqual(input.slice(1), [{ type: 'function_call_output', call_id: 'call_a', output: 'ok' }, user('Also this.')]);
    });

    it('shows no signature in the preview', () => {
        const preview = new OpenAIResponsesProvider().getPreview([{ role: 'model', parts: [{ text: 'Hi.', thoughtSignature: OWN }] }]);
        assert.deepEqual(preview, [{ role: 'model', parts: [{ text: 'Hi.' }] }]);
    });
});
