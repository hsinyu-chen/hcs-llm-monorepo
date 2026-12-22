import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../dist/index.js';

const CONFIG = { apiKey: 'test-key' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];

let originalFetch;
let requests;
let respond;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    requests = [];
    respond = () => Response.json({ totalTokens: 2 });
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (!url.endsWith('/models/test-model:countTokens')) throw new Error(`Unexpected fetch: ${url}`);
        requests.push(JSON.parse(init.body).contents);
        return respond();
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function count(config = CONFIG, contents = CONTENTS) {
    return new GeminiProvider().countTokens(config, 'test-model', contents);
}

describe('GeminiProvider countTokens', () => {
    it('answers the number the API gives, zero included', async () => {
        assert.equal(await count(), 2);
        respond = () => Response.json({ totalTokens: 0 });
        assert.equal(await count(), 0);
        assert.deepEqual(requests, [CONTENTS, CONTENTS]);
    });

    it('answers 0 for no contents and sends nothing, with or without a key', async () => {
        assert.equal(await count(CONFIG, []), 0);
        assert.equal(await count({}, []), 0);
        assert.deepEqual(requests, []);
    });

    it('rejects without an API key and sends nothing', async () => {
        await assert.rejects(count({}), /API key is required/);
        assert.deepEqual(requests, []);
    });

    it('rejects with the reason when the request fails', async () => {
        respond = () => Response.json({ error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT' } }, { status: 400 });
        await assert.rejects(count(), /API key not valid/);
        respond = () => { throw new TypeError('Failed to fetch'); };
        await assert.rejects(count(), /Failed to fetch/);
    });

    it('rejects when the answer has no count', async () => {
        respond = () => Response.json({});
        await assert.rejects(count(), /no token count/);
    });
});
