import { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeProvider } from '../dist/index.js';

export const BASE_URL = 'http://claude.test';
export const USER_HELLO = [{ role: 'user', parts: [{ text: 'Hello' }] }];
export const TOOL = { name: 'look', description: 'Looks at a place.', parameters: { type: 'object', properties: { at: { type: 'string' } }, required: ['at'] } };

export function sse(...events) {
    return events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

export const messageStart = (usage = {}) => ({ type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1, ...usage } } });
export const ping = { type: 'ping' };
export const messageDelta = (stopReason, outputTokens = 4, stopDetails = null) =>
    ({ type: 'message_delta', delta: { stop_reason: stopReason, stop_details: stopDetails }, usage: { output_tokens: outputTokens } });

const block = (index, start, ...deltas) => [
    { type: 'content_block_start', index, content_block: start },
    ...deltas.map(delta => ({ type: 'content_block_delta', index, delta })),
    { type: 'content_block_stop', index }
];
export const text = (index, ...pieces) => block(index, { type: 'text', text: '' }, ...pieces.map(piece => ({ type: 'text_delta', text: piece })));
export const thinking = (index, summary, signature) => block(index, { type: 'thinking', thinking: '', signature: '' },
    ...(summary ? [{ type: 'thinking_delta', thinking: summary }] : []), { type: 'signature_delta', signature });
export const redacted = (index, data) => block(index, { type: 'redacted_thinking', data });
export const toolUse = (index, id, name, ...pieces) => block(index, { type: 'tool_use', id, name, input: {} }, ...pieces.map(piece => ({ type: 'input_json_delta', partial_json: piece })));

/** A whole answer: its blocks between the start and the stop of a message. */
export const answer = (stopReason, ...blocks) => sse(messageStart(), ...blocks.flat(), messageDelta(stopReason), { type: 'message_stop' });

export const errorAnswer = (status, type, message, details) => () => new Response(
    JSON.stringify({ type: 'error', error: { type, message, ...(details ? { details } : {}) }, request_id: 'req_1' }),
    { status, headers: { 'Content-Type': 'application/json' } });

export const requests = [];
let responses;
let originalFetch;

/** Sets the answers of the next requests, in order; the last one repeats. A function returns a Response. */
export function respondWith(...bodiesOrFns) {
    responses = bodiesOrFns;
}

beforeEach(() => {
    originalFetch = globalThis.fetch;
    requests.length = 0;
    respondWith(answer('end_turn', text(0, 'Hi')));
    globalThis.fetch = async (input, init = {}) => {
        requests.push({ url: String(input), headers: Object.fromEntries(new Headers(init.headers)), body: init.body ? JSON.parse(init.body) : undefined, signal: init.signal });
        const next = responses.length > 1 ? responses.shift() : responses[0];
        return typeof next === 'function' ? next(init) : new Response(next, { headers: { 'Content-Type': 'text/event-stream' } });
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

export function providerConfig(overrides = {}, additionalSettings = {}) {
    return { baseUrl: BASE_URL, apiKey: 'test-key', modelId: 'claude-sonnet-5-6', additionalSettings, ...overrides };
}

export async function collect(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return chunks;
}

export async function generate({ provider = new ClaudeProvider(), config = providerConfig(), contents = USER_HELLO, system = '', genConfig = {} } = {}) {
    requests.length = 0;
    const chunks = await collect(provider.generateContentStream(config, contents, system, genConfig));
    assert.ok(requests.length > 0);
    return { request: requests[0], body: requests[0].body, chunks, text: chunks.filter(c => !c.thought).map(c => c.text ?? '').join('') };
}
