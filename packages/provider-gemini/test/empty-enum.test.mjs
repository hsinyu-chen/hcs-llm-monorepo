import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    EmptyEnumRestorer, restoreEmptyEnumArgs, restoreEmptyEnums, rewriteEmptyEnums, rewriteToolParameters
} from '../dist/empty-enum.js';
import { CLASH, EXPECTED, PLAIN_TOOL, RAW, SCHEMA, STAND_IN, TOOL, TOOL_STAND_IN } from './fixtures.mjs';

const MAX_PENDING = 6 * STAND_IN.length;

/** Each character of `text` as a JSON \u escape. */
function unicodeEscape(text) {
    return [...text].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
}

function deepFreeze(value) {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        Object.values(value).forEach(deepFreeze);
    }
    return value;
}

function restorerFor(schema) {
    const { plan } = rewriteEmptyEnums(schema);
    assert.ok(plan);
    return new EmptyEnumRestorer(schema, plan);
}

function restore(schema, pieces) {
    const restorer = restorerFor(schema);
    return pieces.map(piece => restorer.push(piece)).join('') + restorer.flush();
}

async function collect(chunks) {
    const out = [];
    for await (const chunk of chunks) out.push(chunk);
    return out;
}

async function* fromArray(chunks) {
    yield* chunks;
}

describe('rewriteEmptyEnums', () => {
    it('returns a schema without an empty enum value as is, with no plan', () => {
        const schema = { type: 'object', properties: { shade: { type: 'string', enum: ['none', 'dark'] } } };
        const rewrite = rewriteEmptyEnums(schema);
        assert.equal(rewrite.schema, schema);
        assert.equal(rewrite.plan, undefined);
    });

    it('replaces every empty enum value with the stand-in and keeps everything else', () => {
        const { schema, plan } = rewriteEmptyEnums(SCHEMA);
        const side = { type: 'string', enum: ['left', 'right', STAND_IN] };
        assert.deepEqual(schema, {
            type: 'object',
            properties: {
                size: { type: 'string', enum: ['small', 'large', STAND_IN] },
                label: { type: 'string' },
                parts: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            finish: { type: 'string', enum: [STAND_IN, 'matte', 'gloss'] },
                            shade: { type: 'string', enum: ['none', 'dark'] }
                        },
                        required: ['finish'],
                        propertyOrdering: ['finish', 'shade']
                    }
                },
                mark: { anyOf: [{ type: 'string', enum: ['x', STAND_IN] }, { type: 'null' }] },
                tags: { type: 'array', items: { type: 'string', enum: ['hot', 'cold', STAND_IN] } },
                tone: { type: ['string', 'null'], enum: ['soft', STAND_IN] },
                front: side,
                back: side,
                blank: { type: 'string', enum: [STAND_IN] }
            },
            required: ['size', 'parts', 'blank']
        });
        assert.equal(plan.standIn, STAND_IN);
        assert.equal(plan.rewritten.size, 7);
        assert.equal(schema.properties.front, schema.properties.back);
        assert.equal(schema.properties.label, SCHEMA.properties.label);
        assert.equal(schema.properties.parts.items.properties.shade, SCHEMA.properties.parts.items.properties.shade);
        assert.equal(schema.properties.mark.anyOf[1], SCHEMA.properties.mark.anyOf[1]);
    });

    it('picks the next free stand-in when an enum already uses one', () => {
        const { schema, plan } = rewriteEmptyEnums(CLASH);
        assert.equal(plan.standIn, `${STAND_IN}1`);
        assert.deepEqual(schema.properties.pick.anyOf[0].enum, [`${STAND_IN}1`, 'a']);
        assert.equal(schema.properties.pick.anyOf[1], CLASH.properties.pick.anyOf[1]);
    });

    it('leaves a schema with $schema untouched', () => {
        const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...SCHEMA };
        const rewrite = rewriteEmptyEnums(schema);
        assert.equal(rewrite.schema, schema);
        assert.equal(rewrite.plan, undefined);
    });

    it('never mutates its input and gives the same result for the same schema twice', () => {
        const before = structuredClone(SCHEMA);
        const frozen = deepFreeze(structuredClone(SCHEMA));
        const first = rewriteEmptyEnums(frozen);
        const second = rewriteEmptyEnums(frozen);
        assert.deepEqual(frozen, before);
        assert.deepEqual(first.schema, second.schema);
        assert.equal(first.plan.standIn, second.plan.standIn);
        assert.deepEqual(first.schema, rewriteEmptyEnums(SCHEMA).schema);
    });

    it('rewrites and restores a root that is a string enum', () => {
        const schema = { type: 'string', enum: ['a', ''] };
        assert.deepEqual(rewriteEmptyEnums(schema).schema, { type: 'string', enum: ['a', STAND_IN] });
        assert.equal(restore(schema, [String.raw`"\"\""`]), '""');
        assert.equal(restore(schema, ['"a"']), '"a"');
    });
});

describe('EmptyEnumRestorer', () => {
    it('restores every rewritten position and leaves the rest of the text as received', () => {
        assert.equal(restore(SCHEMA, [RAW]), EXPECTED);
    });

    it('gives the same text for every split into two and three pieces, holding back at most six characters per stand-in character', () => {
        const check = pieces => {
            const restorer = restorerFor(SCHEMA);
            let out = '';
            for (const piece of pieces) {
                out += restorer.push(piece);
                assert.ok(restorer.pendingLength <= MAX_PENDING, JSON.stringify(pieces));
            }
            assert.equal(out + restorer.flush(), EXPECTED, JSON.stringify(pieces));
        };
        for (let i = 0; i <= RAW.length; i++) {
            check([RAW.slice(0, i), RAW.slice(i)]);
            for (let j = i; j <= RAW.length; j++) check([RAW.slice(0, i), RAW.slice(i, j), RAW.slice(j)]);
        }
    });

    it('holds back no more than six characters per stand-in character for a \\u-escaped stand-in', () => {
        const restorer = restorerFor(SCHEMA);
        const raw = `{"blank": "${unicodeEscape('""A')}"}`;
        let out = '';
        for (const c of raw) {
            out += restorer.push(c);
            assert.ok(restorer.pendingLength <= MAX_PENDING);
        }
        assert.equal(out + restorer.flush(), raw);
    });

    it('leaves the stand-in alone in free text, keys and enums that were not rewritten', () => {
        const raw = String.raw`{"\"\"": "\"\"", "label": "\"\"", "parts": [{"shade": "\"\""}]}`;
        assert.equal(restore(SCHEMA, [raw]), raw);
    });

    it('restores only the stand-in, not an existing enum value equal to the base stand-in', () => {
        assert.equal(restore(CLASH, [String.raw`{"pick": "\"\""}`]), String.raw`{"pick": "\"\""}`);
        assert.equal(restore(CLASH, [String.raw`{"pick": "\"\"1"}`]), '{"pick": ""}');
    });

    it('compares the decoded value, so any escape spelling of the stand-in is restored', () => {
        assert.equal(restore(SCHEMA, [`{"blank": "${unicodeEscape(STAND_IN)}"}`]), '{"blank": ""}');
        assert.equal(restore(SCHEMA, [`{"blank": "\\"${unicodeEscape('"')}"}`]), '{"blank": ""}');
        const escapedKey = `"bl${unicodeEscape('a')}nk"`;
        assert.equal(restore(SCHEMA, [`{${escapedKey}: "\\"\\""}`]), `{${escapedKey}: ""}`);
    });

    it('leaves a value that only starts like the stand-in, a prefix of it and an empty value as received', () => {
        for (const raw of [String.raw`{"blank": "\"\"x"}`, String.raw`{"blank": "\""}`, '{"blank": ""}']) {
            assert.equal(restore(SCHEMA, [raw]), raw);
        }
    });

    it('passes keys that name Object.prototype members through without touching the prototype chain', () => {
        const raw = String.raw`{"__proto__": {"blank": "\"\""}, "constructor": "\"\"", "toString": ["\"\""], "blank": "\"\""}`;
        const expected = String.raw`{"__proto__": {"blank": "\"\""}, "constructor": "\"\"", "toString": ["\"\""], "blank": ""}`;
        assert.equal(restore(SCHEMA, [raw]), expected);
    });

    it('scans past numbers, booleans and null', () => {
        const raw = String.raw`{"n": -1.5e+3, "t": true, "f": false, "z": null, "a": [0, 1], "blank": "\"\""}`;
        assert.equal(restore(SCHEMA, [raw]), raw.replace(String.raw`"\"\""`, '""'));
    });

    it('passes invalid JSON, keys outside the schema and text after the root value through', () => {
        const passthrough = [
            String.raw`{"size" "\"\"", "blank": "\"\""}`,
            String.raw`{"size": "small" "blank": "\"\""}`,
            String.raw`{"blank": tru, "size": "\"\""}`,
            String.raw`{"blank": "\q", "size": "\"\""}`,
            '```json\n' + String.raw`{"blank": "\"\""}` + '\n```',
            String.raw`{"other": {"blank": "\"\""}, "list": ["\"\""]}`
        ];
        for (const raw of passthrough) assert.equal(restore(SCHEMA, [raw]), raw);

        const trailer = '\n```\n' + String.raw`Note: "\"\"" {"blank": "\"\""}`;
        assert.equal(restore(SCHEMA, [String.raw`{"blank": "\"\""}` + trailer]), '{"blank": ""}' + trailer);
    });

    it('releases held text on flush when the input ends inside a possible stand-in', () => {
        const restorer = restorerFor(SCHEMA);
        assert.equal(restorer.push(String.raw`{"blank": "\"`), '{"blank": "');
        assert.equal(restorer.pendingLength, 2);
        assert.equal(restorer.flush(), String.raw`\"`);
        assert.equal(restorer.pendingLength, 0);
    });
});

describe('restoreEmptyEnums', () => {
    it('passes thought chunks through untouched without disturbing the scan of the text', async () => {
        const thought = { text: String.raw`{ [ "\"\"`, thought: true };
        const chunks = await collect(restoreEmptyEnums(fromArray([
            { text: '{"blank": ' },
            thought,
            { text: String.raw`"\"\""}` }
        ]), restorerFor(SCHEMA)));
        assert.equal(chunks.length, 3);
        assert.equal(chunks[1], thought);
        assert.equal(chunks.filter(c => !c.thought).map(c => c.text).join(''), '{"blank": ""}');
    });

    it('rethrows an input error without releasing held text', async () => {
        const boom = new Error('boom');
        async function* failing() {
            yield { text: String.raw`{"blank": "\"` };
            throw boom;
        }
        const chunks = [];
        await assert.rejects(async () => {
            for await (const chunk of restoreEmptyEnums(failing(), restorerFor(SCHEMA))) chunks.push(chunk);
        }, err => err === boom);
        assert.deepEqual(chunks, [{ text: '{"blank": "' }]);
    });
});

describe('rewriteToolParameters', () => {
    it('keeps a tool without an empty enum value as the same object, with no plan', () => {
        const { tools, plans } = rewriteToolParameters([PLAIN_TOOL]);
        assert.equal(tools[0], PLAIN_TOOL);
        assert.equal(plans.size, 0);
    });

    it('rewrites each tool with its own stand-in and leaves the declaration untouched', () => {
        const before = structuredClone(TOOL);
        const { tools, plans } = rewriteToolParameters([deepFreeze(structuredClone(TOOL))]);
        const properties = tools[0].parameters.properties;
        assert.deepEqual(properties.finish.enum, [TOOL_STAND_IN, 'matte', STAND_IN]);
        assert.deepEqual(properties.layers.items.anyOf[0].enum, ['base', TOOL_STAND_IN]);
        assert.deepEqual(properties.note, before.parameters.properties.note);
        assert.equal(tools[0].name, TOOL.name);
        assert.equal(plans.get(TOOL.name).plan.standIn, TOOL_STAND_IN);
        assert.deepEqual(TOOL, before);
    });

    it('leaves a parameter schema with $schema untouched', () => {
        const tool = { ...TOOL, parameters: { $schema: 'https://json-schema.org/draft/2020-12/schema', ...TOOL.parameters } };
        const { tools, plans } = rewriteToolParameters([tool]);
        assert.equal(tools[0], tool);
        assert.equal(plans.size, 0);
    });
});

describe('restoreEmptyEnumArgs', () => {
    const { plans } = rewriteToolParameters([TOOL]);

    it('restores the stand-in at rewritten positions of a call to a rewritten tool only', async () => {
        const call = { name: TOOL.name, args: {
            finish: TOOL_STAND_IN,
            note: TOOL_STAND_IN,
            layers: ['base', TOOL_STAND_IN, null],
            grip: { tone: TOOL_STAND_IN, memo: TOOL_STAND_IN },
            extra: TOOL_STAND_IN
        } };
        const other = { functionCall: { name: 'other', args: { finish: TOOL_STAND_IN } } };
        const text = { text: TOOL_STAND_IN };
        const chunks = await collect(restoreEmptyEnumArgs(fromArray([{ functionCall: call, finishReason: 'STOP' }, other, text]), plans));
        assert.deepEqual(chunks[0], {
            functionCall: { name: TOOL.name, args: {
                finish: '',
                note: TOOL_STAND_IN,
                layers: ['base', '', null],
                grip: { tone: '', memo: TOOL_STAND_IN },
                extra: TOOL_STAND_IN
            } },
            finishReason: 'STOP'
        });
        assert.equal(chunks[1], other);
        assert.equal(chunks[2], text);
        assert.equal(call.args.finish, TOOL_STAND_IN);
    });

    it('leaves an enum value equal to the base stand-in alone', async () => {
        const args = { finish: STAND_IN, layers: [STAND_IN] };
        const [chunk] = await collect(restoreEmptyEnumArgs(fromArray([{ functionCall: { name: TOOL.name, args } }]), plans));
        assert.equal(chunk.functionCall.args, args);
    });

    it('keeps a key named __proto__ as a key', async () => {
        const args = JSON.parse(String.raw`{"__proto__": "\"\"1", "finish": "\"\"1"}`);
        const [chunk] = await collect(restoreEmptyEnumArgs(fromArray([{ functionCall: { name: TOOL.name, args } }]), plans));
        const restored = chunk.functionCall.args;
        assert.equal(restored.finish, '');
        assert.ok(Object.hasOwn(restored, '__proto__'));
        assert.equal(Object.getPrototypeOf(restored), Object.prototype);
    });
});
