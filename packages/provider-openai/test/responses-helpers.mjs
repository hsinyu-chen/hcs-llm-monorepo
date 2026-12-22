import { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIResponsesProvider } from '../dist/index.js';

export const BASE_URL = 'http://openai.test/v1';
export const USER_HELLO = [{ role: 'user', parts: [{ text: 'Hello' }] }];

export function sse(...events) {
    return events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

export const completed = (usage = { input_tokens: 10, output_tokens: 4, input_tokens_details: { cached_tokens: 6 } }) =>
    ({ type: 'response.completed', response: { status: 'completed', usage } });
export const textDelta = delta => ({ type: 'response.output_text.delta', delta });
export const reasoningDone = encrypted => ({ type: 'response.output_item.done', item: { type: 'reasoning', summary: [], encrypted_content: encrypted } });
export const functionCallAdded = (outputIndex, callId, name) => ({
    type: 'response.output_item.added',
    output_index: outputIndex,
    item: { type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: '' }
});
export const argumentsDelta = (outputIndex, delta) => ({ type: 'response.function_call_arguments.delta', output_index: outputIndex, delta });
export const functionCallDone = (callId, name, args) =>
    ({ type: 'response.output_item.done', item: { type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: args } });

export const requests = [];
let respond;
let originalFetch;

/** Sets the body of the next responses; a function gets the request init and returns a Response. */
export function respondWith(bodyOrFn) {
    respond = typeof bodyOrFn === 'function'
        ? bodyOrFn
        : () => new Response(bodyOrFn, { headers: { 'Content-Type': 'text/event-stream' } });
}

beforeEach(() => {
    originalFetch = globalThis.fetch;
    requests.length = 0;
    respondWith(sse(textDelta('Hi'), completed()));
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.endsWith('/responses')) {
            requests.push({ url, headers: init.headers, body: JSON.parse(init.body), signal: init.signal });
            return respond(init);
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

export function providerConfig(overrides = {}, additionalSettings = {}) {
    return { baseUrl: BASE_URL, apiKey: 'test-key', modelId: 'gpt-6.2-sol', additionalSettings, ...overrides };
}

export async function generate({ config = providerConfig(), contents = USER_HELLO, system = '', genConfig = {} } = {}) {
    requests.length = 0;
    const chunks = [];
    for await (const chunk of new OpenAIResponsesProvider().generateContentStream(config, contents, system, genConfig)) {
        chunks.push(chunk);
    }
    assert.equal(requests.length, 1);
    return { request: requests[0], body: requests[0].body, chunks };
}
