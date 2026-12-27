import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../dist/index.js';
import { EXPECTED, PLAIN_TOOL, RAW, SCHEMA, STAND_IN, TOOL, TOOL_STAND_IN } from './fixtures.mjs';

const STREAM_PATH = ':streamGenerateContent';
const PROVIDER_CONFIG = { apiKey: 'test-key', modelId: 'test-model' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];
const USAGE = { promptTokenCount: 3, candidatesTokenCount: 1, cachedContentTokenCount: 0 };
const encoder = new TextEncoder();

let originalFetch;
let urls;
let bodies;
let respond;

function sseEvent(response) {
    return `data: ${JSON.stringify(response)}\n\n`;
}

function candidateResponse(parts, finishReason) {
    return { candidates: [{ content: { role: 'model', parts }, ...(finishReason && { finishReason }) }], usageMetadata: USAGE };
}

function sseResponse(...responses) {
    return new Response(responses.map(sseEvent).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
}

/** Streams `first`, then errors the body with whatever `failure` resolves to. */
function failingSseResponse(first, failure) {
    return new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode(sseEvent(first))); },
        async pull(controller) { controller.error(await failure); }
    }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function textOf(chunks) {
    return chunks.filter(c => c.text !== undefined && !c.thought).map(c => c.text).join('');
}

beforeEach(() => {
    originalFetch = globalThis.fetch;
    urls = [];
    bodies = [];
    respond = () => sseResponse(candidateResponse([{ text: '{}' }], 'STOP'));
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.includes(STREAM_PATH) && init.method === 'POST') {
            urls.push(url);
            bodies.push(JSON.parse(init.body));
            return respond();
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

async function generate(genConfig) {
    const chunks = [];
    for await (const chunk of new GeminiProvider().generateContentStream(PROVIDER_CONFIG, CONTENTS, '', genConfig)) {
        chunks.push(chunk);
    }
    assert.equal(bodies.length, 1);
    return { body: bodies[0], chunks };
}

async function bodyFromSendMessageStream(genConfig) {
    for await (const _ of await new GeminiProvider().sendMessageStream(PROVIDER_CONFIG, CONTENTS, '', genConfig)) { /* drain */ }
    return bodies.pop();
}

describe('GeminiProvider empty enum values', () => {
    it('sends a schema without an empty enum value as before and passes the text through', async () => {
        const schema = { type: 'object', properties: { shade: { type: 'string', enum: ['none', 'dark'] } } };
        const raw = String.raw`{"shade": "\"\""}`;
        respond = () => sseResponse(candidateResponse([{ text: raw }], 'STOP'));
        const expectedBody = await bodyFromSendMessageStream({ responseSchema: schema });
        const { body, chunks } = await generate({ responseSchema: schema });
        assert.deepEqual(body, expectedBody);
        assert.equal(textOf(chunks), raw);
    });

    it('sends the stand-in for every empty enum value and restores the response text', async () => {
        respond = () => sseResponse(
            candidateResponse([{ text: RAW.slice(0, 40) }]),
            candidateResponse([{ text: RAW.slice(40, 41) }, { text: RAW.slice(41, 120) }]),
            candidateResponse([{ text: RAW.slice(120) }], 'STOP')
        );
        const { body, chunks } = await generate({ responseSchema: SCHEMA });
        const sent = body.generationConfig.responseSchema;
        assert.deepEqual(sent.properties.size.enum, ['small', 'large', STAND_IN]);
        assert.deepEqual(sent.properties.parts.items.properties.finish.enum, [STAND_IN, 'matte', 'gloss']);
        assert.deepEqual(sent.properties.parts.items.properties.shade.enum, ['none', 'dark']);
        assert.deepEqual(sent.properties.tags.items.enum, ['hot', 'cold', STAND_IN]);
        assert.deepEqual(sent.properties.blank.enum, [STAND_IN]);
        assert.equal(textOf(chunks), EXPECTED);
        assert.equal(chunks.length, 4);
    });

    it('sends a schema with $schema unchanged and does not restore its response', async () => {
        const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...SCHEMA };
        const raw = String.raw`{"blank": "\"\""}`;
        respond = () => sseResponse(candidateResponse([{ text: raw }], 'STOP'));
        const { body, chunks } = await generate({ responseSchema: schema });
        assert.deepEqual(body.generationConfig.responseJsonSchema, schema);
        assert.equal('responseSchema' in body.generationConfig, false);
        assert.equal(textOf(chunks), raw);
    });

    it('sends a schema with definitions unchanged in the field that knows them, and does not restore its response', async () => {
        const text = { type: 'string' };
        const shade = { type: 'string', enum: ['', 'dark'] };
        const raw = String.raw`{"shade": "\"\""}`;
        respond = () => sseResponse(candidateResponse([{ text: raw }], 'STOP'));
        const schemas = [
            { $defs: { shade }, type: 'object', properties: { shade: { $ref: '#/$defs/shade' }, name: text }, required: ['shade'] },
            { $defs: { unused: text }, type: 'object', properties: { shade } },
            { type: 'object', properties: { shade, inner: { $ref: '#' } } }
        ];
        for (const schema of schemas) {
            bodies = [];
            const { body, chunks } = await generate({ responseSchema: schema });
            assert.deepEqual(body.generationConfig.responseJsonSchema, schema);
            assert.equal('responseSchema' in body.generationConfig, false);
            assert.equal(body.generationConfig.responseMimeType, 'application/json');
            assert.equal(textOf(chunks), raw);
        }
    });

    it('sends the rewritten schema with a cached content name too', async () => {
        const { body } = await generate({ responseSchema: SCHEMA, cachedContentName: 'cachedContents/test' });
        assert.equal(body.cachedContent, 'cachedContents/test');
        assert.deepEqual(body.generationConfig.responseSchema.properties.blank.enum, [STAND_IN]);
    });

    it('keeps the text field, usage and thought signature on a chunk whose text is all held back', async () => {
        respond = () => sseResponse(
            candidateResponse([{ text: '{"blank": "' }]),
            candidateResponse([{ text: String.raw`\"\"`, thoughtSignature: 'sig' }]),
            candidateResponse([{ text: '"}' }], 'STOP')
        );
        const { chunks } = await generate({ responseSchema: SCHEMA });
        assert.equal(chunks.length, 3);
        assert.equal(chunks[1].text, '');
        assert.equal(chunks[1].thoughtSignature, 'sig');
        assert.deepEqual(chunks[1].usageMetadata, { prompt: 3, candidates: 1, cached: 0 });
        assert.equal(textOf(chunks), '{"blank": ""}');
    });

    it('counts the thinking as output, also before the answer and at a stop without content', async () => {
        const event = (content, usageMetadata, finishReason) => ({ candidates: [{ ...(content && { content: { role: 'model', parts: [content] } }), finishReason }], usageMetadata });
        respond = () => sseResponse(
            event({ text: 'Adding up', thought: true }, { promptTokenCount: 60, totalTokenCount: 352, thoughtsTokenCount: 292 }),
            event({ text: '14:05' }, { promptTokenCount: 60, cachedContentTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 725, thoughtsTokenCount: 655 }),
            event(undefined, { promptTokenCount: 60, cachedContentTokenCount: 40, candidatesTokenCount: 46, totalTokenCount: 761, thoughtsTokenCount: 655 }, 'STOP')
        );
        const { chunks } = await generate({});
        assert.deepEqual(chunks.map(c => c.usageMetadata), [
            { prompt: 60, candidates: 292, cached: 0 },
            { prompt: 60, candidates: 665, cached: 40 },
            { prompt: 60, candidates: 701, cached: 40 }
        ]);
    });

    it('releases held text in one more chunk when the stream ends inside a possible stand-in', async () => {
        respond = () => sseResponse(candidateResponse([{ text: String.raw`{"blank": "\"` }]));
        const { chunks } = await generate({ responseSchema: SCHEMA });
        assert.equal(chunks.length, 2);
        assert.equal(chunks[0].text, '{"blank": "');
        assert.deepEqual(chunks[1], { text: String.raw`\"` });
    });

    it('passes every part of a truncated last response on at once and releases held text after them', async () => {
        const thought = String.raw`{ "\"\"`;
        respond = () => sseResponse(candidateResponse([
            { text: String.raw`{"blank": "\"\"` },
            { text: thought, thought: true },
            { functionCall: { name: 'lookup', args: { q: STAND_IN } } }
        ], 'MAX_TOKENS'));
        const { chunks } = await generate({ responseSchema: SCHEMA });
        assert.equal(chunks.length, 4);
        assert.equal(chunks[0].text, '{"blank": "');
        assert.equal(chunks[0].finishReason, 'MAX_TOKENS');
        assert.equal(chunks[1].text, thought);
        assert.equal(chunks[1].thought, true);
        assert.equal(chunks[2].text, undefined);
        assert.deepEqual(chunks[2].functionCall, { name: 'lookup', args: { q: STAND_IN } });
        assert.equal(chunks[2].finishReason, 'MAX_TOKENS');
        assert.deepEqual(chunks[3], { text: String.raw`\"\"` });
    });

    it('rejects a request that the API blocks with its reason', async () => {
        respond = () => sseResponse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, usageMetadata: { promptTokenCount: 3 } });
        await assert.rejects(generate({}), { name: 'LLMRefusalError', message: 'Gemini blocked the request: PROHIBITED_CONTENT' });
    });

    it('ends an answer that a filter stops with its finish reason', async () => {
        respond = () => sseResponse(candidateResponse([{ text: 'The lamp' }]), candidateResponse(undefined, 'SAFETY'));
        const { chunks } = await generate({});
        assert.deepEqual([textOf(chunks), chunks.at(-1).finishReason], ['The lamp', 'SAFETY']);
    });

    it('throws the abort reason without releasing held text when aborted inside a possible stand-in', async () => {
        const controller = new AbortController();
        const reason = new Error('stopped');
        const aborted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(controller.signal.reason)));
        respond = () => failingSseResponse(candidateResponse([{ text: String.raw`{"blank": "\"` }]), aborted);

        const stream = new GeminiProvider().generateContentStream(PROVIDER_CONFIG, CONTENTS, '', { responseSchema: SCHEMA, signal: controller.signal });
        const first = await stream.next();
        assert.equal(first.value.text, '{"blank": "');
        controller.abort(reason);
        await assert.rejects(stream.next(), err => err === reason);
    });

    it('rethrows a body error without releasing held text', async () => {
        const failure = new Error('connection reset');
        respond = () => failingSseResponse(candidateResponse([{ text: String.raw`{"blank": "\"` }]), Promise.resolve(failure));
        const chunks = [];
        await assert.rejects(async () => {
            for await (const chunk of new GeminiProvider().generateContentStream(PROVIDER_CONFIG, CONTENTS, '', { responseSchema: SCHEMA })) {
                chunks.push(chunk);
            }
        }, err => err === failure);
        assert.equal(textOf(chunks), '{"blank": "');
    });
});

describe('GeminiProvider empty enum values in tool parameters', () => {
    it('sends tools without an empty enum value as before', async () => {
        const expectedBody = await bodyFromSendMessageStream({ tools: [PLAIN_TOOL] });
        const { body } = await generate({ tools: [PLAIN_TOOL] });
        assert.deepEqual(body, expectedBody);
    });

    it('sends the stand-in in the parameters, leaves the declaration untouched and restores the call args', async () => {
        const before = structuredClone(TOOL);
        respond = () => sseResponse(candidateResponse([
            { functionCall: { name: TOOL.name, args: { finish: TOOL_STAND_IN, note: TOOL_STAND_IN, layers: [TOOL_STAND_IN, 'base'] } } }
        ], 'STOP'));
        const { body, chunks } = await generate({ tools: [TOOL] });
        const sent = body.tools[0].functionDeclarations[0].parameters;
        assert.deepEqual(sent.properties.finish.enum, [TOOL_STAND_IN, 'matte', STAND_IN]);
        assert.deepEqual(TOOL, before);
        assert.deepEqual(chunks[0].functionCall, { name: TOOL.name, args: { finish: '', note: TOOL_STAND_IN, layers: ['', 'base'] } });
    });

    it('restores the response text and the call args each by its own stand-in', async () => {
        respond = () => sseResponse(candidateResponse([
            { text: String.raw`{"blank": "\"\""}` },
            { functionCall: { name: TOOL.name, args: { finish: STAND_IN, layers: [TOOL_STAND_IN] } } }
        ], 'STOP'));
        const { body, chunks } = await generate({ responseSchema: SCHEMA, tools: [TOOL] });
        assert.deepEqual(body.generationConfig.responseSchema.properties.blank.enum, [STAND_IN]);
        assert.deepEqual(body.tools[0].functionDeclarations[0].parameters.properties.finish.enum, [TOOL_STAND_IN, 'matte', STAND_IN]);
        assert.equal(textOf(chunks), '{"blank": ""}');
        assert.deepEqual(chunks[1].functionCall.args, { finish: STAND_IN, layers: [''] });
    });
});

describe('GeminiProvider sampling', () => {
    async function generationConfigFor(settings, genConfig = {}) {
        const config = { ...PROVIDER_CONFIG, ...settings };
        for await (const _ of new GeminiProvider().generateContentStream(config, CONTENTS, '', genConfig)) { /* drain */ }
        return bodies.pop().generationConfig;
    }

    it('sends no penalties set on the profile or the request, and sends the other sampling values', async () => {
        const penalties = { presence_penalty: 0.3, frequency_penalty: 0.4 };
        for (const modelId of ['gemini-4-hydrogen', 'gemini-3.8-flash']) {
            const sent = await generationConfigFor({ modelId, ...penalties, temperature: 0.7, additionalSettings: { topP: 0.9, topK: 40 } }, penalties);
            assert.equal('presencePenalty' in sent, false, modelId);
            assert.equal('frequencyPenalty' in sent, false, modelId);
            assert.deepEqual([sent.temperature, sent.topP, sent.topK], [0.7, 0.9, 40], modelId);
        }
    });

    it('sends no penalty for an unlisted id older than 2.5', async () => {
        const sent = await generationConfigFor({ modelId: 'gemini-2.0-flash' });
        assert.equal('presencePenalty' in sent, false);
        assert.equal('frequencyPenalty' in sent, false);
    });
});

describe('GeminiProvider API version', () => {
    it('sends the request to the v1beta API', async () => {
        await generate({});
        assert.ok(urls[0].includes(`/v1beta/models/${PROVIDER_CONFIG.modelId}:`), urls[0]);
    });
});
