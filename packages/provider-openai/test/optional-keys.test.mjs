import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AbsentKeyFilter, strictSchema } from '../dist/optional-keys.js';

const text = { type: 'string' };
const orNull = node => ({ anyOf: [node, { type: 'null' }] });
const object = (properties, required) => ({ type: 'object', properties, ...(required && { required }) });
const closed = properties => ({ type: 'object', properties, additionalProperties: false, required: Object.keys(properties) });

const SCHEMA = {
    ...object({
        summary: text,
        people: object({ 陳小明: { $ref: '#/$defs/person' }, "Hera's \"sister\"": { $ref: '#/$defs/person' } }),
        note: { type: ['string', 'null'] },
        list: { type: 'array', items: object({ id: text, tag: text }, ['id']) }
    }, ['summary']),
    $defs: { person: object({ place: text, mood: { type: 'string', enum: ['calm', 'angry'] } }) }
};

function filter(schema, ...parts) {
    const editor = new AbsentKeyFilter(schema);
    return parts.map(part => editor.push(part)).join('') + editor.flush();
}

describe('strictSchema', () => {
    it('requires every key and lets the optional ones be null, without touching the input', () => {
        const before = structuredClone(SCHEMA);
        const person = orNull({ $ref: '#/$defs/person' });
        assert.deepEqual(strictSchema(SCHEMA), {
            ...closed({
                summary: text,
                people: orNull(closed({ 陳小明: person, "Hera's \"sister\"": person })),
                note: { type: ['string', 'null'] },
                list: orNull({ type: 'array', items: closed({ id: text, tag: orNull(text) }) })
            }),
            $defs: { person: closed({ place: orNull(text), mood: orNull({ type: 'string', enum: ['calm', 'angry'] }) }) }
        });
        assert.deepEqual(SCHEMA, before);
    });

    it('leaves a key alone whose value can be null already', () => {
        const nullable = [{ type: 'null' }, { type: ['integer', 'null'] }, { enum: ['a', null] }, orNull(text), { $ref: '#/$defs/maybe' }];
        for (const value of nullable) {
            const { properties } = strictSchema({ ...object({ value }), $defs: { maybe: orNull(text) } });
            assert.deepEqual(properties.value, value);
        }
    });

    it('goes by the enum where there is one', () => {
        const value = { type: ['string', 'null'], enum: ['a', 'b'] };
        assert.deepEqual(strictSchema(object({ value })).properties.value, orNull(value));
        assert.equal(filter(object({ value }), '{"value":null}'), '{}');
    });

    it('adds null inside the branches of an anyOf', () => {
        const schema = object({ step: { anyOf: [object({ kind: text, by: text }, ['kind']), text] } }, ['step']);
        assert.deepEqual(strictSchema(schema), closed({ step: { anyOf: [closed({ kind: text, by: orNull(text) }), text] } }));
    });
});

describe('AbsentKeyFilter', () => {
    const cases = [
        ['first, middle and last', '{"summary":"x","people":null,"list":null}', '{"summary":"x"}'],
        ['before a member that stays', '{"people":null,"list":null,"summary":"x"}', '{"summary":"x"}'],
        ['nested, in an object that is left empty', '{"summary":"x","people":{"陳小明":null}}', '{"summary":"x","people":{}}'],
        ['behind a reference and in array elements', String.raw`{"summary":"x","people":{"陳小明":{"place":null,"mood":"calm"}},"list":[{"id":"1","tag":null},{"id":"2","tag":"b"}]}`,
            '{"summary":"x","people":{"陳小明":{"mood":"calm"}},"list":[{"id":"1"},{"id":"2","tag":"b"}]}'],
        ['with escapes in the key', String.raw`{"summary":"x","peopl\u0065":{"\u9673小明":null,"Hera's \"sister\"":{"place":"inn","mood":null}}}`,
            String.raw`{"summary":"x","peopl\u0065":{"Hera's \"sister\"":{"place":"inn"}}}`]
    ];

    for (const [what, sent, expected] of cases) {
        it(`takes out nulls: ${what}, wherever the text is cut`, () => {
            const spaced = sent.replaceAll(/([{,:])(?=["n{])/g, '$1 \n');
            for (const raw of [sent, spaced]) {
                assert.deepEqual(JSON.parse(filter(SCHEMA, raw)), JSON.parse(expected));
                const whole = filter(SCHEMA, raw);
                for (let i = 0; i <= raw.length; i++) assert.equal(filter(SCHEMA, raw.slice(0, i), raw.slice(i)), whole);
                assert.equal(filter(SCHEMA, ...raw), whole);
            }
        });
    }

    it('keeps a null where the schema allows one, the key is required or unknown, and in arrays and strings', () => {
        const schema = object({ kept: text, note: { type: ['string', 'null'] }, list: { type: 'array', items: text } }, ['kept']);
        for (const raw of ['{"kept":null,"note":null}', '{"other":null}', '{"list":[null,null]}', '{"kept":"{\\"list\\":null}, \\"list\\":null"}', 'null']) {
            assert.equal(filter(schema, raw), raw);
        }
    });

    it('keeps the null when another branch of an anyOf allows it for the same key', () => {
        const schema = { anyOf: [object({ note: text }), object({ note: { type: ['string', 'null'] } }, ['note'])] };
        assert.equal(filter(schema, '{"note":null}'), '{"note":null}');
    });

    it('passes text on as soon as a value has begun, and text that is not JSON as it is', () => {
        const editor = new AbsentKeyFilter(SCHEMA);
        assert.equal(editor.push('{"summary":"Lar'), '{"summary":"Lar');
        assert.equal(editor.push('ry","people'), 'ry"');
        assert.equal(editor.push('":{'), ',"people":{');
        for (const raw of ['```json\n{"people":null}\n```', '{"summary":"x","people":nope}', '{"summary":"x" "people":null}', '{"summary":"x"}\n{"people":null}']) {
            assert.equal(filter(SCHEMA, raw), raw);
            assert.equal(filter(SCHEMA, ...raw), raw);
        }
    });

    it('releases what it holds when the text ends early', () => {
        for (const raw of ['{"summary":"x","peo', '{"summary":"x","people":', '{"summary":"x","people":nu']) assert.equal(filter(SCHEMA, raw), raw);
    });
});
