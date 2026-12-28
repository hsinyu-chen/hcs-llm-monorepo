import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LlamaCppProvider } from '../dist/index.js';

const BASE_URL = 'http://llama.test';
const CONTENTS = [{ role: 'user', parts: [{ text: 'A or B?' }] }];

const ANSWER = {
    choices: [{
        index: 0,
        finish_reason: 'length',
        message: { role: 'assistant', content: 'A' },
        logprobs: {
            content: [{
                id: 236776, token: 'A', bytes: [65], logprob: -0.1,
                top_logprobs: [
                    { id: 236776, token: 'A', bytes: [65], logprob: -0.1 },
                    { id: 562, token: ' B', bytes: [32, 66], logprob: -2.5 }
                ]
            }]
        }
    }]
};

let originalFetch;
/** Every request's path in send order; slot requests carry their action. */
let calls;
let chatBody;
let respondChat;
let respondProps;

beforeEach(() => {
    calls = [];
    chatBody = undefined;
    respondChat = () => Response.json(ANSWER);
    respondProps = () => Response.json({ model_alias: 'props-model', total_slots: 1 });
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const url = new URL(String(input));
        const action = url.searchParams.get('action');
        calls.push(action ? `${action} ${JSON.parse(init.body).filename}` : url.pathname);
        init.signal?.throwIfAborted();
        if (url.pathname === '/props') return respondProps();
        if (url.pathname === '/slots/0') return Response.json({});
        if (url.pathname === '/v1/chat/completions') {
            chatBody = JSON.parse(init.body);
            return respondChat(init.signal);
        }
        throw new Error(`Unexpected fetch: ${input}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    LlamaCppProvider.invalidatePropsCache();
});

function candidates({ settings = {}, config = {}, tokenConfig = {} } = {}) {
    const providerConfig = { baseUrl: BASE_URL, modelId: 'test-model', additionalSettings: settings, ...config };
    return new LlamaCppProvider().getNextTokenCandidates(providerConfig, CONTENTS, 'Pick one.', { topN: 40, ...tokenConfig });
}

describe('LlamaCppProvider next-token candidates', () => {
    it('returns the first token candidates in the order the server lists them', async () => {
        assert.deepEqual(await candidates(), [{ token: 'A', logprob: -0.1 }, { token: ' B', logprob: -2.5 }]);
    });

    it('asks for one token without streaming and keeps the profile settings', async () => {
        await candidates({ settings: { topK: 64, enableThinking: true }, config: { temperature: 1, maxOutputTokens: 500 } });
        assert.equal(chatBody.max_tokens, 1);
        assert.equal(chatBody.logprobs, true);
        assert.equal(chatBody.top_logprobs, 40);
        assert.equal('stream' in chatBody, false);
        assert.equal(chatBody.model, 'test-model');
        assert.equal(chatBody.temperature, 1);
        assert.equal(chatBody.top_k, 64);
        assert.deepEqual(chatBody.chat_template_kwargs, { enable_thinking: true });
        assert.deepEqual(chatBody.messages, [
            { role: 'system', content: 'Pick one.' },
            { role: 'user', content: 'A or B?' }
        ]);
    });

    it('sends only the props and chat requests when no snapshot is asked for', async () => {
        await candidates();
        assert.deepEqual(calls, ['/props', '/v1/chat/completions']);
    });

    it('restores and saves the snapshot of its cache lane', async () => {
        await candidates({ tokenConfig: { cacheLane: 'side' } });
        const [, restore, chat, save] = calls;
        assert.match(restore, /^restore /);
        assert.equal(chat, '/v1/chat/completions');
        assert.equal(save, restore.replace('restore', 'save'));
        assert.equal(calls.length, 4);
    });

    it('does not save a read-only snapshot', async () => {
        await candidates({ tokenConfig: { cachedContentName: 'main.bin', cachedContentReadOnly: true } });
        assert.equal(calls.some(call => call.startsWith('save')), false);
    });

    it('rejects when the server returns no probabilities', async () => {
        for (const logprobs of [undefined, null, { content: [] }, { content: [{ token: 'A', top_logprobs: [] }] }]) {
            respondChat = () => Response.json({ choices: [{ message: { content: 'A' }, logprobs }] });
            await assert.rejects(candidates(), /no token probabilities/);
        }
    });

    it('rejects with the server message on an error status, and logs nothing of it', async t => {
        const logs = ['error', 'warn'].map(level => t.mock.method(console, level));
        respondChat = () => Response.json({ error: { message: 'context too long' } }, { status: 400 });
        await assert.rejects(candidates(), { status: 400, message: 'llama.cpp OAI error (400): context too long' });
        assert.deepEqual(logs.map(log => log.mock.callCount()), [0, 0]);
    });

    it('rejects with the abort reason and leaves the snapshot unsaved', async () => {
        const controller = new AbortController();
        const reason = new Error('stopped');
        respondChat = signal => {
            controller.abort(reason);
            signal.throwIfAborted();
        };
        await assert.rejects(candidates({ tokenConfig: { cacheLane: 'side', signal: controller.signal } }), reason);
        assert.equal(calls.some(call => call.startsWith('save')), false);
    });
});
