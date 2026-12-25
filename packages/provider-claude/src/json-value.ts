import { JsonScanner, TextEditor } from '@hcs/llm-core';

const VALUE_START: Readonly<Record<string, RegExp>> = { object: /\{/, array: /\[/ };

/**
 * Passes on only the JSON object or array of an answer whose format was asked for but not enforced: no code fence, no
 * sentence around it. An answer without one passes whole, at the end.
 */
export class JsonValueFilter implements TextEditor {
    private readonly scanner = new JsonScanner({});
    private readonly start: RegExp;
    private started = false;
    private depth = 0;
    private held = '';

    /** `type` is that of the schema's root. */
    constructor(type: unknown) {
        this.start = VALUE_START[String(type)] ?? /[{[]/;
    }

    push(text: string): string {
        if (!this.started) {
            this.held += text;
            const start = this.held.search(this.start);
            if (start < 0) return '';
            this.started = true;
            text = this.held.slice(start);
            this.held = '';
        } else if (this.depth === 0) {
            return '';
        }

        let out = '';
        for (const { kind, raw } of this.scanner.scan(text)) {
            out += raw;
            if (kind === 'start' && (raw === '{' || raw === '[')) this.depth++;
            if (kind === 'end' && (raw === '}' || raw === ']') && --this.depth === 0) break;
        }
        return out;
    }

    flush(): string {
        return this.held;
    }
}
