import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { prepareSchema, SchemaPlace } from '../dist/index.js';

const text = { type: 'string' };

describe('prepareSchema', () => {
    it('closes every object and drops annotations, without touching the input', () => {
        const schema = {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            title: 'Turn',
            type: 'object',
            description: 'A turn.',
            properties: {
                title: { type: 'string', description: 'A key with the name of an annotation stays.' },
                mood: { type: 'string', enum: ['', 'calm'], default: 'calm', description: 'Mood.' },
                items: {
                    type: 'array',
                    items: { type: 'object', title: 'Item', properties: { name: text, count: { type: 'integer' } }, required: ['name', 'count'] }
                },
                change: { anyOf: [{ type: 'object', properties: { by: { type: 'integer', description: 'Amount.' } }, required: ['by'] }, { type: 'null' }], description: 'Change.' },
                owner: { $ref: '#/$defs/person' }
            },
            required: ['title', 'mood', 'items', 'change', 'owner'],
            $defs: { person: { type: 'object', description: 'Someone.', properties: { name: text }, required: ['name'] } }
        };
        const before = structuredClone(schema);

        assert.deepEqual(prepareSchema(schema), {
            type: 'object',
            properties: {
                title: text,
                mood: { type: 'string', enum: ['', 'calm'] },
                items: {
                    type: 'array',
                    items: { type: 'object', properties: { name: text, count: { type: 'integer' } }, required: ['name', 'count'], additionalProperties: false }
                },
                change: { anyOf: [{ type: 'object', properties: { by: { type: 'integer' } }, required: ['by'], additionalProperties: false }, { type: 'null' }] },
                owner: { $ref: '#/$defs/person' }
            },
            required: ['title', 'mood', 'items', 'change', 'owner'],
            additionalProperties: false,
            $defs: { person: { type: 'object', properties: { name: text }, required: ['name'], additionalProperties: false } }
        });
        assert.deepEqual(schema, before);
    });

    it('requires only what the schema requires, in the order of the properties', () => {
        const schema = {
            type: 'object',
            properties: { a: text, b: { type: 'object', properties: { c: text } }, d: text },
            required: ['d', 'gone', 'a']
        };
        const prepared = prepareSchema(schema);
        assert.deepEqual(prepared.required, ['a', 'd']);
        assert.deepEqual(prepared.properties.b.required, []);
    });

    it('returns a value that is not an object as is', () => {
        for (const value of [undefined, null, 'x', 3]) assert.equal(prepareSchema(value), value);
    });
});

describe('SchemaPlace', () => {
    const schema = {
        $defs: { person: { type: 'object', properties: { name: text, friend: { $ref: '#/$defs/person' } } }, 'a/b~c': text },
        type: 'object',
        properties: {
            people: { type: 'array', items: { anyOf: [{ $ref: '#/$defs/person' }, { type: 'object', properties: { name: { type: 'null' } } }] } },
            again: { $ref: '#' },
            odd: { $ref: '#/$defs/a~1b~0c' },
            lost: { $ref: '#/$defs/nobody' },
            elsewhere: { $ref: 'https://example.com/schema' }
        }
    };
    const { person } = schema.$defs;
    const root = SchemaPlace.of(schema);

    it('follows members, elements, every branch of an anyOf and references', () => {
        const element = root.member('people').item();
        assert.ok(element.nodes.includes(person));
        assert.deepEqual(element.member('name').nodes, [text, { type: 'null' }]);
        assert.ok(element.member('friend').member('friend').nodes.includes(person));
        assert.ok(root.member('again').member('again').nodes.includes(schema));
        assert.ok(root.member('odd').nodes.includes(schema.$defs['a/b~c']));
    });

    it('finds nothing behind an unknown key, a wrong kind of value or a reference it cannot resolve', () => {
        for (const place of [root.member('nobody'), root.member('toString'), root.item(), root.member('lost').member('x'), root.member('elsewhere').item()]) {
            assert.deepEqual(place.nodes, []);
        }
        assert.equal(root.member('lost').nodes.length, 1);
    });
});
