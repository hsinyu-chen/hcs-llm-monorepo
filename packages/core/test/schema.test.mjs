import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { prepareSchema } from '../dist/index.js';

describe('prepareSchema', () => {
    it('closes every object, requires all its properties and drops annotations, without touching the input', () => {
        const schema = {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            title: 'Turn',
            type: 'object',
            description: 'A turn.',
            properties: {
                mood: { type: 'string', enum: ['', 'calm'], default: 'calm', description: 'Mood.' },
                items: {
                    type: 'array',
                    items: {
                        type: 'object',
                        title: 'Item',
                        properties: { name: { type: 'string' }, count: { type: 'integer' } },
                        required: ['name']
                    }
                },
                note: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Kept inside anyOf.' }
            },
            required: ['mood']
        };
        const before = structuredClone(schema);

        assert.deepEqual(prepareSchema(schema), {
            type: 'object',
            properties: {
                mood: { type: 'string', enum: ['', 'calm'] },
                items: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: { name: { type: 'string' }, count: { type: 'integer' } },
                        required: ['name', 'count'],
                        additionalProperties: false
                    }
                },
                note: { anyOf: [{ type: 'string' }, { type: 'null' }] }
            },
            required: ['mood', 'items', 'note'],
            additionalProperties: false
        });
        assert.deepEqual(schema, before);
    });

    it('returns a value that is not an object as is', () => {
        for (const value of [undefined, null, 'x', 3]) assert.equal(prepareSchema(value), value);
    });
});
