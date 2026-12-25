import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeProvider } from '../dist/index.js';
import { TOOL, answer, generate, providerConfig, redacted, respondWith, text, thinking, toolUse } from './helpers.mjs';

const user = (...parts) => ({ role: 'user', parts });
const model = (...parts) => ({ role: 'model', parts });
const say = value => ({ text: value });
const call = (id, extra = {}) => ({ functionCall: { ...(id ? { id } : {}), name: 'look', args: { at: 'door' } }, ...extra });
const result = (id, response = { seen: 'door' }) => ({ functionResponse: { ...(id ? { id } : {}), name: 'look', response } });

const sentText = value => ({ type: 'text', text: value });
const sentCall = id => ({ type: 'tool_use', id, name: 'look', input: { at: 'door' } });
const sentResult = (id, content = '{"seen":"door"}') => ({ type: 'tool_result', tool_use_id: id, content });

const block = signature => ({ type: 'thinking', thinking: 'Hm.', signature });
const signed = (...signatures) => ({ thoughtSignature: `claude:${JSON.stringify(signatures.map(block))}` });

async function messagesFor(contents) {
    return (await generate({ contents })).body.messages;
}

/** The messages of a request with tools, without the cache mark on the last block. */
async function loopMessagesFor(contents) {
    const { messages } = (await generate({ contents, genConfig: { tools: [TOOL] } })).body;
    delete messages.at(-1).content.at(-1).cache_control;
    return messages;
}

describe('ClaudeProvider history', () => {
    it('merges neighbours of one role and takes a system message as a user message', async () => {
        assert.deepEqual(await messagesFor([user(say('One')), { role: 'system', parts: [say('Two')] }, model(say('A')), model(say('B')), user(say('Three'))]), [
            { role: 'user', content: [sentText('One'), sentText('Two')] },
            { role: 'assistant', content: [sentText('A'), sentText('B')] },
            { role: 'user', content: [sentText('Three')] }
        ]);
    });

    it('leaves out blank text, thoughts and messages with nothing else', async () => {
        assert.deepEqual(await messagesFor([user(say('One'), say(' \n')), model({ text: 'Hm.', thought: true }), model(say('')), user(say('Two'))]), [
            { role: 'user', content: [sentText('One'), sentText('Two')] }
        ]);
    });

    it('begins with a user message when the history was cut before a model message', async () => {
        assert.deepEqual(await messagesFor([model(say('A')), user(say('Go'))]), [
            { role: 'user', content: [sentText('…')] },
            { role: 'assistant', content: [sentText('A')] },
            { role: 'user', content: [sentText('Go')] }
        ]);
    });

    it('puts tool results before the text of the same turn, also when they came as separate messages', async () => {
        assert.deepEqual(await messagesFor([user(say('Go')), model(say('Wait.'), call('a')), user(result('a')), user(say('Next'))]), [
            { role: 'user', content: [sentText('Go')] },
            { role: 'assistant', content: [sentText('Wait.'), sentCall('a')] },
            { role: 'user', content: [sentResult('a'), sentText('Next')] }
        ]);
    });

    it('pairs calls and results without an id by position, also over two result messages', async () => {
        const [, calls, results] = await messagesFor([user(say('Go')), model(call(), call()), user(result('', 'first')), user(result('', 'second'))]);
        assert.deepEqual(calls.content, [sentCall('call_0_0'), sentCall('call_0_1')]);
        assert.deepEqual(results.content, [sentResult('call_0_0', 'first'), sentResult('call_0_1', 'second')]);
    });

    it('replaces the characters that the API does not take in an id, the same way in call and result', async () => {
        const ids = ['a:1', 'a/1', 'toolu_01-é'];
        const [, calls, results] = await messagesFor([user(say('Go')), model(...ids.map(id => call(id))), user(...ids.map(id => result(id)))]);
        const sent = ['a_3a1', 'a_2f1', 'toolu_01-_e9'];
        assert.deepEqual(calls.content.map(b => b.id), sent);
        assert.deepEqual(results.content.map(b => b.tool_use_id), sent);
    });

    it('sends the thinking of the tool loop in progress before the calls it led to', async () => {
        const [, first, , second] = await loopMessagesFor([
            user(say('Go')),
            model(say('Wait.'), call('a', signed('s1', 's2')), call('b', signed('s3'))),
            user(result('a'), result('b')),
            model(call('c', signed('s4'))),
            user(result('c'))
        ]);
        assert.deepEqual(first.content, [block('s1'), block('s2'), sentText('Wait.'), sentCall('a'), block('s3'), sentCall('b')]);
        assert.deepEqual(second.content, [block('s4'), sentCall('c')]);
    });

    it('sends no thinking from before the last user message that is not a tool result', async () => {
        const loop = [user(say('Go')), model(call('a', signed('s1'))), user(result('a'))];
        for (const next of [[user(say('Next'))], [model(say('Done.')), user(say('Next'))]]) {
            const messages = await loopMessagesFor([...loop, ...next]);
            assert.equal(JSON.stringify(messages).includes('thinking'), false);
        }
    });

    it('sends no thinking in a request without tools, nor from a loop whose beginning was cut off', async () => {
        const rest = [model(call('a', signed('s1'))), user(result('a')), model(call('b', signed('s2'))), user(result('b'))];
        for (const messages of [await messagesFor([user(say('Go')), ...rest]), await loopMessagesFor(rest)]) {
            assert.equal(JSON.stringify(messages).includes('thinking'), false);
            assert.equal(messages.length, 5);
        }
    });

    it('ignores the signature of another provider', async () => {
        const [, message] = await loopMessagesFor([user(say('Go')), model(call('a', { thoughtSignature: 'openai-responses:abc' }), call('b', { thoughtSignature: 'Q2lnQUJv' })), user(result('a'), result('b'))]);
        assert.deepEqual(message.content, [sentCall('a'), sentCall('b')]);
    });

    it('returns the thinking of its own answer unchanged', async () => {
        respondWith(answer('tool_use', thinking(0, 'Look first.', 'sig-1'), redacted(1, 'opaque'), text(2, 'Wait.'), toolUse(3, 'a', 'look', '{"at":"door"}'), thinking(4, '', 'sig-2'), toolUse(5, 'b', 'look', '{"at":"door"}')));
        const { chunks } = await generate({ genConfig: { tools: [TOOL] } });
        const parts = chunks.filter(c => c.functionCall).map(({ functionCall, thoughtSignature }) => ({ functionCall, thoughtSignature }));
        const [, message] = await loopMessagesFor([user(say('Go')), model(say('Wait.'), ...parts), user(result('a'), result('b'))]);
        assert.deepEqual(message.content, [
            { type: 'thinking', thinking: 'Look first.', signature: 'sig-1' }, { type: 'redacted_thinking', data: 'opaque' }, sentText('Wait.'), sentCall('a'),
            { type: 'thinking', thinking: '', signature: 'sig-2' }, sentCall('b')
        ]);
    });

    it('keeps no signature in a preview', () => {
        assert.deepEqual(new ClaudeProvider().getPreview([model(call('a', signed('s1')))]), [model(call('a'))]);
    });

    it('gives an answer without tools no signature', async () => {
        respondWith(answer('end_turn', thinking(0, 'Hm.', 'sig-1'), text(1, 'Hi')));
        const { chunks } = await generate({ config: providerConfig() });
        assert.equal(chunks.some(c => c.thoughtSignature), false);
    });
});
