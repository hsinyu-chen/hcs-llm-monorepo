import {
    editText, isOptionalKey, isSchemaNode, JsonPiece, JsonScanner, LLMStreamChunk, prepareSchema, SchemaNode, SchemaPlace, TextEditor, visitSchema
} from '@hcs/llm-core';

function takesNull(place: SchemaPlace): boolean {
    return place.nodes.some(({ type, enum: values }) => {
        if (Array.isArray(values)) return values.includes(null);
        return type === 'null' || (Array.isArray(type) && type.includes('null'));
    });
}

/**
 * The schema for a strict request, which has to list every key in `required`: a key that the caller's
 * schema leaves optional can be null instead. `withoutAbsentKeys` takes these nulls out of the answer.
 */
export function strictSchema(schema: object): object {
    const strict = prepareSchema(schema);
    visitSchema(strict, node => {
        const { properties } = node;
        if (!isSchemaNode(properties)) return;
        for (const [key, value] of Object.entries(properties)) {
            if (isOptionalKey(node, key) && !takesNull(SchemaPlace.of(strict, value))) properties[key] = { anyOf: [value, { type: 'null' }] };
        }
        node['required'] = Object.keys(properties);
    });
    return strict;
}

function hasOptionalKeys(schema: object): boolean {
    let found = false;
    visitSchema(schema, node => {
        const { properties } = node;
        found ||= isSchemaNode(properties) && Object.keys(properties).some(key => isOptionalKey(node, key));
    });
    return found;
}

/** Takes `"key": null` out of JSON text where the caller's schema has an optional key that cannot be null. */
export class AbsentKeyFilter implements TextEditor {
    private readonly scanner: JsonScanner;
    /** A member from its comma to its value, until the first character of the value tells whether it stays. */
    private held: string | undefined;
    private dropping = false;
    private lastSent = '';

    constructor(schema: object) {
        this.scanner = new JsonScanner(schema);
    }

    push(text: string): string {
        let out = '';
        for (const piece of this.scanner.scan(text)) out += this.pass(piece);
        return out;
    }

    flush(): string {
        return this.release();
    }

    private pass(piece: JsonPiece): string {
        if (piece.kind === 'member') this.held = '';
        else if (piece.kind === 'start' && this.held !== undefined && piece.raw === 'n' && piece.owner && this.isAbsent(piece.owner.place, piece.owner.key)) this.dropping = true;
        else if (piece.kind === 'start' || piece.kind === 'rest') return this.release() + this.send(piece.raw);

        if (this.held === undefined) return this.send(piece.raw);
        this.held += piece.raw;
        if (this.dropping && piece.kind === 'end') {
            this.held = undefined;
            this.dropping = false;
        }
        return '';
    }

    private isAbsent(object: SchemaPlace, key: string): boolean {
        return object.nodes.some((node: SchemaNode) => isOptionalKey(node, key)) && !takesNull(object.member(key));
    }

    private release(): string {
        const held = this.held ?? '';
        this.held = undefined;
        this.dropping = false;
        // The members before this one were all dropped, and the comma with them.
        return this.send(this.lastSent === '{' && held.startsWith(',') ? held.slice(1) : held);
    }

    private send(text: string): string {
        this.lastSent = text.trimEnd().at(-1) ?? this.lastSent;
        return text;
    }
}

/** The answer to a strict request as the caller's own schema describes it. */
export function withoutAbsentKeys(chunks: AsyncGenerator<LLMStreamChunk>, schema: object | undefined): AsyncGenerator<LLMStreamChunk> {
    return schema && hasOptionalKeys(schema) ? editText(chunks, new AbsentKeyFilter(schema)) : chunks;
}
