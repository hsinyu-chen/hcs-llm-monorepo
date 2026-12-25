import { LLMStreamChunk } from './llm-provider.js';
import { SchemaPlace } from './schema.js';

/** A piece of scanned JSON text. The `raw` parts of all pieces, in order, are the text as received. */
export type JsonPiece = { readonly raw: string } & (
    /** What a member of an object begins with: the comma before it, or the quote of the first key. */
    | { readonly kind: 'member' }
    /** The first character of a value; `owner` is the object it is a member of, if it is one. */
    | { readonly kind: 'start'; readonly place: SchemaPlace; readonly owner?: { readonly place: SchemaPlace; readonly key: string } }
    /** Inside a string value; `decoded` is empty until an escape is complete. */
    | { readonly kind: 'text'; readonly decoded: string }
    /** The last character of a value. A number has none: only what follows shows that it is over. */
    | { readonly kind: 'end' }
    | { readonly kind: 'other' }
    /** Everything after the value, or from the first character that is not JSON. */
    | { readonly kind: 'rest' }
);

type ScanState =
    | 'value' | 'valueOrClose' | 'keyOrClose' | 'key' | 'colon' | 'commaOrClose'
    | 'string' | 'number' | 'literal' | 'rest';

interface Frame {
    readonly kind: 'object' | 'array';
    readonly place: SchemaPlace;
    /** Of the member being read. */
    key: string;
}

const WHITESPACE = /[ \t\n\r]/;
const DIGIT_OR_MINUS = /[-0-9]/;
const NUMBER_CHAR = /[-+.0-9eE]/;
const HEX_DIGIT = /[0-9a-fA-F]/;
const UNICODE_ESCAPE_LENGTH = 4;
const LITERALS: Readonly<Record<string, string>> = { t: 'true', f: 'false', n: 'null' };
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
    '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t'
};

/** Reads JSON text that arrives in parts, cut anywhere, and tells which place of the schema each value is at. */
export class JsonScanner {
    private readonly root: SchemaPlace;
    private readonly stack: Frame[] = [];
    private state: ScanState = 'value';

    private isKey = false;
    private decodedKey = '';
    private escape: 'none' | 'backslash' | 'unicode' = 'none';
    private unicodeDigits = '';
    private literalRest = '';

    constructor(schema: object) {
        this.root = SchemaPlace.of(schema);
    }

    *scan(text: string): Generator<JsonPiece> {
        for (let i = 0; i < text.length;) {
            if (this.state === 'rest') {
                yield { kind: 'rest', raw: text.slice(i) };
                return;
            }
            const piece = this.step(text[i]);
            if (!piece) continue;
            yield piece;
            i++;
        }
    }

    /** Returns nothing when `c` must be read again in the new state. */
    private step(c: string): JsonPiece | undefined {
        switch (this.state) {
            case 'string':
                return this.stringChar(c);
            case 'number':
                if (NUMBER_CHAR.test(c)) return { kind: 'other', raw: c };
                this.endValue();
                return undefined;
            case 'literal':
                if (c !== this.literalRest[0]) return this.fail();
                this.literalRest = this.literalRest.slice(1);
                if (this.literalRest) return { kind: 'other', raw: c };
                return this.endValue(c);
        }

        if (WHITESPACE.test(c)) return { kind: 'other', raw: c };
        const top = this.stack[this.stack.length - 1];
        switch (this.state) {
            case 'valueOrClose':
                return c === ']' ? this.close(c) : this.startValue(c);
            case 'value':
                return this.startValue(c);
            case 'keyOrClose':
                return c === '}' ? this.close(c) : this.startKey(c, 'member');
            case 'key':
                return this.startKey(c, 'other');
            case 'colon':
                if (c !== ':') return this.fail();
                this.state = 'value';
                return { kind: 'other', raw: c };
            case 'commaOrClose':
                if (c === ',') {
                    this.state = top.kind === 'object' ? 'key' : 'value';
                    return { kind: top.kind === 'object' ? 'member' : 'other', raw: c };
                }
                return c === (top.kind === 'object' ? '}' : ']') ? this.close(c) : this.fail();
        }
        return this.fail();
    }

    private startValue(c: string): JsonPiece | undefined {
        const top = this.stack[this.stack.length - 1];
        const owner = top?.kind === 'object' ? { place: top.place, key: top.key } : undefined;
        const place = !top ? this.root : owner ? owner.place.member(owner.key) : top.place.item();
        if (c === '{') {
            this.stack.push({ kind: 'object', place, key: '' });
            this.state = 'keyOrClose';
        } else if (c === '[') {
            this.stack.push({ kind: 'array', place, key: '' });
            this.state = 'valueOrClose';
        } else if (c === '"') {
            this.isKey = false;
            this.state = 'string';
        } else if (DIGIT_OR_MINUS.test(c)) {
            this.state = 'number';
        } else if (Object.hasOwn(LITERALS, c)) {
            this.literalRest = LITERALS[c].slice(1);
            this.state = 'literal';
        } else {
            return this.fail();
        }
        return { kind: 'start', raw: c, place, owner };
    }

    private startKey(c: string, kind: 'member' | 'other'): JsonPiece | undefined {
        if (c !== '"') return this.fail();
        this.isKey = true;
        this.decodedKey = '';
        this.state = 'string';
        return { kind, raw: c };
    }

    private close(c: string): JsonPiece {
        this.stack.pop();
        return this.endValue(c);
    }

    private endValue(raw = ''): JsonPiece {
        this.state = this.stack.length ? 'commaOrClose' : 'rest';
        return { kind: 'end', raw };
    }

    private fail(): undefined {
        this.state = 'rest';
        return undefined;
    }

    private stringChar(c: string): JsonPiece | undefined {
        if (this.escape === 'unicode') {
            if (!HEX_DIGIT.test(c)) return this.fail();
            this.unicodeDigits += c;
            if (this.unicodeDigits.length < UNICODE_ESCAPE_LENGTH) return this.stringPiece(c, '');
            this.escape = 'none';
            return this.stringPiece(c, String.fromCharCode(parseInt(this.unicodeDigits, 16)));
        }
        if (this.escape === 'backslash') {
            if (c === 'u') {
                this.escape = 'unicode';
                this.unicodeDigits = '';
                return this.stringPiece(c, '');
            }
            if (!Object.hasOwn(SIMPLE_ESCAPES, c)) return this.fail();
            this.escape = 'none';
            return this.stringPiece(c, SIMPLE_ESCAPES[c]);
        }
        if (c === '\\') {
            this.escape = 'backslash';
            return this.stringPiece(c, '');
        }
        if (c !== '"') return this.stringPiece(c, c);
        if (!this.isKey) return this.endValue(c);
        this.stack[this.stack.length - 1].key = this.decodedKey;
        this.state = 'colon';
        return { kind: 'other', raw: c };
    }

    private stringPiece(raw: string, decoded: string): JsonPiece {
        if (!this.isKey) return { kind: 'text', raw, decoded };
        this.decodedKey += decoded;
        return { kind: 'other', raw };
    }
}

/** Changes text that arrives in parts. */
export interface TextEditor {
    /** Returns what can be sent on now; the rest is held back. */
    push(text: string): string;
    /** Returns the text still held back when the input ends. */
    flush(): string;
}

/**
 * Passes every chunk on as it arrives, with non-thought text run through the editor; text still held when
 * the input ends follows as one more chunk. An error from the input is rethrown without releasing held text.
 */
export async function* editText(chunks: AsyncIterable<LLMStreamChunk>, editor: TextEditor): AsyncGenerator<LLMStreamChunk> {
    for await (const chunk of chunks) {
        yield chunk.text === undefined || chunk.thought ? chunk : { ...chunk, text: editor.push(chunk.text) };
    }
    const held = editor.flush();
    if (held) yield { text: held };
}
