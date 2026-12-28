import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { LlamaCppProvider } from '../dist/index.js';

const CONFIG = { baseUrl: 'http://localhost:8080' };

let originalFetch;
let requests;
let respond;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    requests = [];
    respond = () => Response.json({ tokens: [1, 2, 3] });
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (!url.endsWith('/tokenize')) throw new Error(`Unexpected fetch: ${url}`);
        requests.push(JSON.parse(init.body).content);
        return respond(init.signal);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function count(text = 'Hello') {
    return new LlamaCppProvider().countTokens(CONFIG, 'test-model', [{ role: 'user', parts: [{ text }] }]);
}

describe('LlamaCppProvider countTokens', () => {
    it('answers the number of tokens the server lists, zero included', async () => {
        assert.equal(await count(), 3);
        respond = () => Response.json({ tokens: [] });
        assert.equal(await count(), 0);
        assert.deepEqual(requests, ['Hello', 'Hello']);
    });

    it('answers 0 for contents without text and sends nothing', async () => {
        assert.equal(await count(''), 0);
        assert.deepEqual(requests, []);
    });

    it('counts tool calls and tool results', async () => {
        const contents = [
            { role: 'model', parts: [{ functionCall: { name: 'look', args: { at: 'door' } } }] },
            { role: 'user', parts: [{ functionResponse: { name: 'look', response: { seen: 'a key' } } }] }
        ];
        assert.equal(await new LlamaCppProvider().countTokens(CONFIG, 'test-model', contents), 3);
        assert.deepEqual(requests, ['look {"at":"door"}\n{"seen":"a key"}']);
    });

    describe('with images', () => {
        const png = { type: 'image_url', image_url: { url: 'data:image/png;base64,UE5H' } };
        const image = { mimeType: 'image/png', data: 'UE5H' };
        const countImages = contents => new LlamaCppProvider().countTokens(CONFIG, 'test-model', contents);
        let bodies;

        beforeEach(() => {
            bodies = [];
            respond = () => Response.json({ object: 'response.input_tokens', input_tokens: 164 });
            globalThis.fetch = async (input, init) => {
                assert.equal(String(input), 'http://localhost:8080/v1/chat/completions/input_tokens');
                bodies.push(JSON.parse(init.body));
                return respond();
            };
        });

        it('lets the server count them with the text as one message', async () => {
            const contents = [{ role: 'user', parts: [{ text: 'Look' }, { image }] }, { role: 'model', parts: [{ functionCall: { name: 'look', args: {} } }] }];
            assert.equal(await countImages(contents), 164);
            assert.equal(await countImages([{ role: 'user', parts: [{ image }] }]), 164);
            assert.deepEqual(bodies, [
                { messages: [{ role: 'user', content: [png, { type: 'text', text: 'Look\nlook {}' }] }] },
                { messages: [{ role: 'user', content: [png] }] }
            ]);
        });

        it('rejects when the server takes no images or answers without a number', async () => {
            respond = () => new Response('image input is not supported', { status: 500 });
            await assert.rejects(countImages([{ role: 'user', parts: [{ image }] }]), { status: 500 });
            respond = () => Response.json({});
            await assert.rejects(countImages([{ role: 'user', parts: [{ image }] }]), /no token count/);
        });
    });

    it('rejects, and leaves no second rejection behind, when the request fails', async () => {
        respond = () => { throw new TypeError('Failed to fetch'); };
        await assert.rejects(count(), /Failed to fetch/);
        // node:test fails the running test on an unhandled rejection, which is reported after this turn.
        await nextTurn();
    });

    it('rejects with the HTTP code and the text of an error answer, and logs nothing of it', async t => {
        const logs = ['error', 'warn'].map(level => t.mock.method(console, level));
        respond = () => new Response('busy', { status: 503 });
        await assert.rejects(count(), { status: 503, message: 'Tokenize failed (503): busy' });
        assert.deepEqual(logs.map(log => log.mock.callCount()), [0, 0]);
    });

    it('rejects when the answer has no token list', async () => {
        respond = () => Response.json({ note: 'no tokens here' });
        await assert.rejects(count(), /no token list/);
    });

    it('fails every count waiting on a hung server at once, and counts again afterwards', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        respond = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        const burst = Promise.allSettled([count(), count()]);
        await nextTurn();
        t.mock.timers.tick(10_000);
        assert.deepEqual((await burst).map(r => r.reason?.message), Array(2).fill('Tokenize timed out after 10000ms'));
        assert.equal(requests.length, 1);

        respond = () => Response.json({ tokens: [1, 2, 3] });
        assert.equal(await count(), 3);
    });
});
