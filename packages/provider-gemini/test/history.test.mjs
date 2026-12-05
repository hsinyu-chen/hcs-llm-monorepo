import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../dist/index.js';

const PROVIDER_CONFIG = { apiKey: 'test-key', modelId: 'gemini-4-hydrogen' };
const OWN_SIGNATURE = 'Q2lnQUJvbXBhc3M=';
const OTHER_SIGNATURE = 'openai-responses:gAAAAABencrypted';

let originalFetch;
let bodies;
let respond;

function sseResponse(parts) {
    const response = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] };
    return new Response(`data: ${JSON.stringify(response)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
}

beforeEach(() => {
    originalFetch = globalThis.fetch;
    bodies = [];
    respond = () => sseResponse([{ text: 'Done.' }]);
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.includes(':streamGenerateContent') && init.method === 'POST') {
            bodies.push(JSON.parse(init.body));
            return respond();
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

async function generate(contents, genConfig = {}) {
    const chunks = [];
    for await (const chunk of new GeminiProvider().generateContentStream(PROVIDER_CONFIG, contents, '', genConfig)) chunks.push(chunk);
    return { body: bodies.at(-1), chunks };
}

describe('GeminiProvider thought signatures', () => {
    it('sends its own signatures and drops those another provider marked', async () => {
        const { body } = await generate([
            { role: 'user', parts: [{ text: 'Go' }] },
            { role: 'model', parts: [{ text: 'Mine.', thoughtSignature: OWN_SIGNATURE }, { text: 'Theirs.', thoughtSignature: OTHER_SIGNATURE }] },
            { role: 'user', parts: [{ text: 'And?' }] }
        ]);
        assert.deepEqual(body.contents[1].parts, [{ text: 'Mine.', thoughtSignature: OWN_SIGNATURE }, { text: 'Theirs.' }]);
    });

    it('shows no signature in the preview', () => {
        const preview = new GeminiProvider().getPreview([{ role: 'model', parts: [{ text: 'Mine.', thoughtSignature: OWN_SIGNATURE }] }]);
        assert.deepEqual(preview, [{ role: 'model', parts: [{ text: 'Mine.' }] }]);
    });
});

describe('GeminiProvider tool call ids', () => {
    it('passes the id of a function call in the response on', async () => {
        respond = () => sseResponse([{ functionCall: { id: 'abc123', name: 'look', args: { at: 'door' } }, thoughtSignature: OWN_SIGNATURE }]);
        const { chunks } = await generate([{ role: 'user', parts: [{ text: 'Go' }] }]);
        assert.deepEqual(chunks[0].functionCall, { id: 'abc123', name: 'look', args: { at: 'door' } });
        assert.equal(chunks[0].thoughtSignature, OWN_SIGNATURE);
    });

    it('leaves the id out of a function call in the response that has none', async () => {
        respond = () => sseResponse([{ functionCall: { name: 'look', args: {} } }]);
        const { chunks } = await generate([{ role: 'user', parts: [{ text: 'Go' }] }]);
        assert.deepEqual(chunks[0].functionCall, { name: 'look', args: {} });
    });

    it('sends a call and its result back without ids, with its own signature, across an agent loop', async () => {
        const tools = [{ name: 'look', description: 'Looks.', parameters: { type: 'object', properties: { at: { type: 'string' } } } }];
        const history = [{ role: 'user', parts: [{ text: 'Go' }] }];

        respond = () => sseResponse([{ functionCall: { id: 'abc123', name: 'look', args: { at: 'door' } }, thoughtSignature: OWN_SIGNATURE }]);
        const first = await generate(history, { tools });
        const callChunk = first.chunks.find(c => c.functionCall);
        history.push(
            { role: 'model', parts: [{ functionCall: callChunk.functionCall, thoughtSignature: callChunk.thoughtSignature }] },
            { role: 'user', parts: [{ functionResponse: { id: callChunk.functionCall.id, name: 'look', response: { seen: 'a door' } } }] }
        );

        respond = () => sseResponse([{ text: 'A door.' }]);
        const second = await generate(history, { tools });
        assert.deepEqual(second.body.contents.slice(1), [
            { role: 'model', parts: [{ functionCall: { name: 'look', args: { at: 'door' } }, thoughtSignature: OWN_SIGNATURE }] },
            { role: 'user', parts: [{ functionResponse: { name: 'look', response: { seen: 'a door' } } }] }
        ]);
        assert.equal(second.chunks[0].text, 'A door.');
    });
});
