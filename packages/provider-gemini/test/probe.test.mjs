import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../dist/index.js';

const URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
const GENERATES = ['generateContent', 'countTokens'];

function model(id, supportedGenerationMethods = GENERATES, inputTokenLimit = 1000) {
    return { name: `models/${id}`, inputTokenLimit, supportedGenerationMethods };
}

function errorBody(code, status, reason) {
    return { error: { code, message: 'No.', status, details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }] } };
}

let originalFetch;
let requests;
let respond;

beforeEach(() => {
    originalFetch = globalThis.fetch;
    requests = [];
    respond = () => Response.json({ models: [model('gemini-4-hydrogen')] });
    globalThis.fetch = async (input, init = {}) => {
        requests.push({ url: String(input), headers: init.headers });
        return respond();
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function probe(config = {}, opts) {
    return new GeminiProvider().probe({ apiKey: 'test-key', ...config }, opts);
}

describe('GeminiProvider probe', () => {
    it('asks once for the models, with the API key', async () => {
        await probe();
        assert.deepEqual(requests, [{ url: URL, headers: { 'x-goog-api-key': 'test-key' } }]);
    });

    it('sends no key when it is blank', async () => {
        await probe({ apiKey: undefined });
        await probe({ apiKey: '  ' });
        assert.deepEqual(requests.map(r => r.headers), [{}, {}]);
    });

    it('lists the models that generate content, its own first and in their order', async () => {
        respond = () => Response.json({
            models: [
                model('some-tts', GENERATES, 8192), model('gemini-3.8-flash'), model('some-embedding', ['embedContent']),
                model('gemini-4-hydrogen', GENERATES, 1048576), model('gemma-9')
            ]
        });
        assert.deepEqual(await probe(), {
            ok: true,
            models: [
                { id: 'gemini-4-hydrogen', contextSize: 1048576 }, { id: 'gemini-3.8-flash', contextSize: 1000 },
                { id: 'some-tts', contextSize: 8192 }, { id: 'gemma-9', contextSize: 1000 }
            ]
        });
    });

    it('skips entries it cannot read and accepts an empty list', async () => {
        respond = () => Response.json({ models: [null, 7, {}, { name: 7, supportedGenerationMethods: GENERATES }, { name: 'models/a' }, { name: 'models/kept', supportedGenerationMethods: GENERATES }] });
        assert.deepEqual(await probe(), { ok: true, models: [{ id: 'kept' }] });
        respond = () => Response.json({ models: [] });
        assert.deepEqual(await probe(), { ok: true, models: [] });
    });

    for (const [status, body] of [
        [400, errorBody(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID')],
        [401, errorBody(401, 'UNAUTHENTICATED', 'ACCESS_TOKEN_TYPE_UNSUPPORTED')],
        [403, errorBody(403, 'PERMISSION_DENIED', 'ACCESS_DENIED')]
    ]) {
        it(`reports unauthorized for a refused key answered with ${status}`, async () => {
            respond = () => Response.json(body, { status });
            assert.deepEqual(await probe(), { ok: false, reason: 'unauthorized', status, message: JSON.stringify(body) });
        });
    }

    it('reports a key that no header can carry as unauthorized and sends nothing', async () => {
        assert.equal((await probe({ apiKey: 'test\u200b-key' })).reason, 'unauthorized');
        assert.deepEqual(requests, []);
    });

    it('reports http for any other error, whatever its body', async () => {
        const bodies = [errorBody(400, 'FAILED_PRECONDITION', 'OTHER'), null, 'text', { error: null }, { error: { details: {} } }, { error: { details: [null] } }];
        for (const body of bodies) {
            respond = () => Response.json(body, { status: 400 });
            assert.deepEqual(await probe(), { ok: false, reason: 'http', status: 400, message: JSON.stringify(body) });
        }
        respond = () => new Response('<html>busy</html>', { status: 429 });
        assert.deepEqual(await probe(), { ok: false, reason: 'http', status: 429, message: '<html>busy</html>' });
    });

    it('reports not-this-server for an answer without a model list', async () => {
        for (const body of [{}, null, [], { models: {} }]) {
            respond = () => Response.json(body);
            assert.deepEqual(await probe(), { ok: false, reason: 'not-this-server', message: JSON.stringify(body) });
        }
    });

    it('throws the signal reason when the caller aborts', async () => {
        const reason = new Error('cancelled');
        await assert.rejects(probe({}, { signal: AbortSignal.abort(reason) }), err => err === reason);
        assert.deepEqual(requests, []);
    });
});
