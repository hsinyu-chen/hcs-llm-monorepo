import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider } from '../dist/index.js';
import { EXPECTED, PLAIN_TOOL, RAW, SCHEMA, STAND_IN } from './fixtures.mjs';

const CONFIG = { apiKey: 'test-key', modelId: 'test-model' };
const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];
const LARGE = { $defs: { row: { type: 'object', properties: { note: { type: 'string' } } } }, type: 'object', properties: { a: { $ref: '#/$defs/row' } } };
const TOO_LARGE = 'The specified schema produces a constraint that has too many states for serving. Typical causes of this error are long property names.';

let originals;
let bodies;
let warnings;
let refusal;
let answer;

const isEnforced = ({ generationConfig: g }) => 'responseSchema' in g || 'responseJsonSchema' in g;
const refuse = (message, headers = { 'Content-Type': 'application/json' }) =>
    new Response(JSON.stringify({ error: { code: 400, message, status: 'INVALID_ARGUMENT' } }), { status: 400, headers });

beforeEach(() => {
    originals = { fetch: globalThis.fetch, warn: console.warn };
    bodies = [];
    warnings = [];
    refusal = () => refuse(TOO_LARGE);
    answer = '{"a":{}}';
    console.warn = text => warnings.push(text);
    globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        bodies.push(body);
        if (isEnforced(body)) return refusal();
        const event = { candidates: [{ content: { role: 'model', parts: [{ text: answer }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 2 } };
        return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    };
});

afterEach(() => {
    globalThis.fetch = originals.fetch;
    console.warn = originals.warn;
});

async function generate(provider, genConfig, { config = CONFIG, contents = CONTENTS } = {}) {
    bodies = [];
    const chunks = [];
    for await (const chunk of provider.generateContentStream(config, contents, 'Be brief.', genConfig)) chunks.push(chunk);
    return { chunks, enforced: bodies.map(isEnforced) };
}

describe('GeminiProvider with a schema too large to enforce', () => {
    it('sends the request again with the schema as the last message', async () => {
        const { chunks, enforced } = await generate(new GeminiProvider(), { responseSchema: LARGE, maxOutputTokens: 50 });
        assert.deepEqual(enforced, [true, false]);
        assert.deepEqual(chunks.map(c => [c.text, c.finishReason]), [[answer, 'STOP']]);
        assert.deepEqual(chunks[0].usageMetadata, { prompt: 9, candidates: 2, cached: 0 });

        const [first, second] = bodies;
        const { responseJsonSchema, ...rest } = first.generationConfig;
        assert.deepEqual(responseJsonSchema, LARGE);
        assert.deepEqual({ ...second, contents: undefined, generationConfig: undefined }, { ...first, contents: undefined, generationConfig: undefined });
        assert.deepEqual(second.generationConfig, rest);
        assert.equal(rest.responseMimeType, 'application/json');
        assert.deepEqual(second.contents.slice(0, -1), first.contents);
        const { role, parts: [{ text }] } = second.contents.at(-1);
        assert.equal(role, 'user');
        assert.deepEqual(JSON.parse(text.slice(text.indexOf('\n'))), LARGE);
    });

    it('remembers the model and the schema, and warns once for them', async () => {
        const provider = new GeminiProvider();
        await Promise.all([1, 2].map(() => provider.generateContentStream(CONFIG, CONTENTS, '', { responseSchema: LARGE }).next()));
        assert.equal(warnings.length, 1);
        assert.deepEqual((await generate(provider, { responseSchema: structuredClone(LARGE) })).enforced, [false]);
        assert.equal(warnings.length, 1);
        assert.deepEqual((await generate(provider, { responseSchema: { ...LARGE, required: ['a'] } })).enforced, [true, false]);
        assert.deepEqual((await generate(provider, { responseSchema: LARGE }, { config: { ...CONFIG, modelId: 'other-model' } })).enforced, [true, false]);
    });

    it('knows the refusal in an answer that is not labelled as JSON', async () => {
        refusal = () => refuse(TOO_LARGE, {});
        assert.deepEqual((await generate(new GeminiProvider(), { responseSchema: LARGE })).enforced, [true, false]);
    });

    it('throws every other error, and this one for a request with tools', async () => {
        const provider = new GeminiProvider();
        await assert.rejects(generate(provider, { responseSchema: LARGE, tools: [PLAIN_TOOL] }), { status: 400, message: /too many states/ });
        assert.equal(bodies.length, 1);
        assert.deepEqual((await generate(provider, { responseSchema: LARGE, tools: [] })).enforced, [true, false]);

        refusal = () => refuse('A schema exceeds the maximum allowed nesting depth.');
        await assert.rejects(generate(new GeminiProvider(), { responseSchema: LARGE }), { status: 400, message: /nesting depth/ });
        assert.equal(bodies.length, 1);
    });

    it('turns both the stand-in and an empty string into an empty enum value', async () => {
        const provider = new GeminiProvider();
        answer = RAW;
        const { chunks } = await generate(provider, { responseSchema: SCHEMA });
        assert.ok(bodies[1].contents.at(-1).parts[0].text.includes(JSON.stringify(STAND_IN)));
        assert.equal(chunks.map(c => c.text).join(''), EXPECTED);
        answer = '{"blank": ""}';
        assert.equal((await generate(provider, { responseSchema: SCHEMA })).chunks.map(c => c.text).join(''), answer);
    });

    it('keeps the cached content and a last turn of the model', async () => {
        const contents = [...CONTENTS, { role: 'model', parts: [{ text: 'Hi' }] }];
        await generate(new GeminiProvider(), { responseSchema: LARGE, cachedContentName: 'cachedContents/test' }, { contents });
        assert.equal(bodies[1].cachedContent, 'cachedContents/test');
        assert.deepEqual(bodies[1].contents.map(c => c.role), ['user', 'model', 'user']);
    });

    it('sends nothing more when it is aborted during the refused request', async () => {
        const controller = new AbortController();
        const reason = new Error('stopped');
        refusal = () => { controller.abort(reason); return refuse(TOO_LARGE); };
        await assert.rejects(generate(new GeminiProvider(), { responseSchema: LARGE, signal: controller.signal }), err => err === reason);
        assert.equal(bodies.length, 1);
    });
});
