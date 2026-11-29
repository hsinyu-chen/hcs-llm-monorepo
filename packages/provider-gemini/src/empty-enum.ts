import { LLMStreamChunk } from '@hcs/llm-core';

interface SchemaNode {
    readonly enum?: unknown;
    readonly properties?: unknown;
    readonly items?: unknown;
    readonly anyOf?: unknown;
    readonly [key: string]: unknown;
}

export interface EmptyEnumPlan {
    readonly standIn: string;
    /** Nodes of the original schema whose `enum` contains `""`. */
    readonly rewritten: ReadonlySet<object>;
}

export interface EmptyEnumRewrite {
    readonly schema: object;
    /** Absent when the schema has no empty enum value and is sent as is. */
    readonly plan?: EmptyEnumPlan;
}

const STAND_IN = '""';
const EMPTY_VALUE = '';

function isNode(value: unknown): value is SchemaNode {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function propertyNodes(node: SchemaNode): SchemaNode[] {
    return isNode(node.properties) ? Object.values(node.properties).filter(isNode) : [];
}

function anyOfNodes(node: SchemaNode): SchemaNode[] {
    return Array.isArray(node.anyOf) ? node.anyOf.filter(isNode) : [];
}

function itemsNodes(node: SchemaNode): SchemaNode[] {
    return isNode(node.items) ? [node.items] : [];
}

function propertyNodesForKey(node: SchemaNode, key: string): SchemaNode[] {
    const properties = node.properties;
    if (!isNode(properties) || !Object.hasOwn(properties, key)) return [];
    const child = properties[key];
    return isNode(child) ? [child] : [];
}

function childNodes(node: SchemaNode): SchemaNode[] {
    return [...propertyNodes(node), ...itemsNodes(node), ...anyOfNodes(node)];
}

/** The nodes plus every node reachable from them through `anyOf`. */
function withAnyOfBranches(nodes: Iterable<SchemaNode>): SchemaNode[] {
    const seen = new Set<SchemaNode>();
    const visit = (node: SchemaNode): void => {
        if (seen.has(node)) return;
        seen.add(node);
        anyOfNodes(node).forEach(visit);
    };
    for (const node of nodes) visit(node);
    return [...seen];
}

function pickStandIn(enumValues: ReadonlySet<unknown>): string {
    let standIn = STAND_IN;
    for (let n = 1; enumValues.has(standIn); n++) standIn = STAND_IN + n;
    return standIn;
}

function rebuild(node: SchemaNode, plan: EmptyEnumPlan, memo: Map<SchemaNode, SchemaNode>): SchemaNode {
    const done = memo.get(node);
    if (done) return done;

    const changes: Record<string, unknown> = {};
    if (plan.rewritten.has(node) && Array.isArray(node.enum)) {
        const values: unknown[] = node.enum;
        changes['enum'] = values.map(value => value === EMPTY_VALUE ? plan.standIn : value);
    }
    if (isNode(node.properties)) {
        const entries = Object.entries(node.properties);
        const rebuilt = entries.map(([key, value]) => [key, isNode(value) ? rebuild(value, plan, memo) : value] as const);
        // Object.fromEntries defines own data properties, so a property named `__proto__` stays a property.
        if (rebuilt.some(([, value], i) => value !== entries[i][1])) changes['properties'] = Object.fromEntries(rebuilt);
    }
    if (isNode(node.items)) {
        const items = rebuild(node.items, plan, memo);
        if (items !== node.items) changes['items'] = items;
    }
    if (Array.isArray(node.anyOf)) {
        const branches: unknown[] = node.anyOf;
        const rebuilt = branches.map(branch => isNode(branch) ? rebuild(branch, plan, memo) : branch);
        if (rebuilt.some((branch, i) => branch !== branches[i])) changes['anyOf'] = rebuilt;
    }

    const result = Object.keys(changes).length ? { ...node, ...changes } : node;
    memo.set(node, result);
    return result;
}

/**
 * Replaces every `""` in the schema's enums with one non-empty stand-in that no enum of the schema uses.
 * Unchanged subtrees keep their references and the input is never mutated.
 */
export function rewriteEmptyEnums(schema: object): EmptyEnumRewrite {
    // The SDK sends a schema with `$schema` as `responseJsonSchema`, a dialect this rewrite does not cover.
    if (!isNode(schema) || Object.hasOwn(schema, '$schema')) return { schema };

    const enumValues = new Set<unknown>();
    const rewritten = new Set<SchemaNode>();
    const seen = new Set<SchemaNode>();
    const visit = (node: SchemaNode): void => {
        if (seen.has(node)) return;
        seen.add(node);
        if (Array.isArray(node.enum)) {
            const values: unknown[] = node.enum;
            values.forEach(value => enumValues.add(value));
            if (values.includes(EMPTY_VALUE)) rewritten.add(node);
        }
        childNodes(node).forEach(visit);
    };
    visit(schema);

    if (rewritten.size === 0) return { schema };
    const plan: EmptyEnumPlan = { standIn: pickStandIn(enumValues), rewritten };
    return { schema: rebuild(schema, plan, new Map()), plan };
}

type LexState =
    | 'value' | 'valueOrClose' | 'keyOrClose' | 'key' | 'colon' | 'commaOrClose'
    | 'string' | 'number' | 'literal' | 'passthrough';

interface Frame {
    readonly kind: 'object' | 'array';
    readonly candidates: readonly SchemaNode[];
    /** Schema nodes the next member value or element may correspond to. */
    childCandidates: readonly SchemaNode[];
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

/**
 * Scans streamed JSON text and turns a string value equal to the stand-in back into `""`, only where the
 * value's schema position is a rewritten enum. Everything else is emitted as received, as soon as received.
 */
export class EmptyEnumRestorer {
    private readonly rootCandidates: readonly SchemaNode[];
    private readonly stack: Frame[] = [];
    private state: LexState = 'value';
    private out = '';

    private isKey = false;
    private matching = false;
    private held = '';
    private decoded = '';
    private escape: 'none' | 'backslash' | 'unicode' = 'none';
    private unicodeDigits = '';
    private literalRest = '';

    constructor(schema: object, private readonly plan: EmptyEnumPlan) {
        this.rootCandidates = isNode(schema) ? withAnyOfBranches([schema]) : [];
    }

    /** Characters of raw text held back while they may still be a stand-in. */
    get pendingLength(): number {
        return this.held.length;
    }

    push(text: string): string {
        for (let i = 0; i < text.length;) {
            if (this.state === 'passthrough') {
                this.out += text.slice(i);
                break;
            }
            if (this.step(text[i])) i++;
        }
        const out = this.out;
        this.out = '';
        return out;
    }

    flush(): string {
        const held = this.held;
        this.held = '';
        this.matching = false;
        return held;
    }

    /** Returns false when `c` must be processed again in the new state. */
    private step(c: string): boolean {
        switch (this.state) {
            case 'string':
                return this.stringChar(c);
            case 'number':
                if (NUMBER_CHAR.test(c)) {
                    this.out += c;
                    return true;
                }
                this.endValue();
                return false;
            case 'literal':
                if (c !== this.literalRest[0]) return this.fail();
                this.out += c;
                this.literalRest = this.literalRest.slice(1);
                if (!this.literalRest) this.endValue();
                return true;
        }

        if (WHITESPACE.test(c)) {
            this.out += c;
            return true;
        }
        const top = this.stack[this.stack.length - 1];
        switch (this.state) {
            case 'valueOrClose':
                if (c === ']') return this.close();
                return this.startValue(c);
            case 'value':
                return this.startValue(c);
            case 'keyOrClose':
                if (c === '}') return this.close();
                return this.startKey(c);
            case 'key':
                return this.startKey(c);
            case 'colon':
                if (c !== ':') return this.fail();
                this.out += c;
                this.state = 'value';
                return true;
            case 'commaOrClose':
                if (c === ',') {
                    this.out += c;
                    this.state = top.kind === 'object' ? 'key' : 'value';
                    return true;
                }
                if (c === (top.kind === 'object' ? '}' : ']')) return this.close();
                return this.fail();
        }
        return this.fail();
    }

    private startValue(c: string): boolean {
        const top = this.stack[this.stack.length - 1];
        const candidates = top ? top.childCandidates : this.rootCandidates;
        if (c === '{') {
            this.stack.push({ kind: 'object', candidates, childCandidates: [] });
            this.state = 'keyOrClose';
        } else if (c === '[') {
            this.stack.push({ kind: 'array', candidates, childCandidates: withAnyOfBranches(candidates.flatMap(itemsNodes)) });
            this.state = 'valueOrClose';
        } else if (c === '"') {
            this.startString(false, candidates.some(node => this.plan.rewritten.has(node)));
        } else if (DIGIT_OR_MINUS.test(c)) {
            this.state = 'number';
        } else if (Object.hasOwn(LITERALS, c)) {
            this.literalRest = LITERALS[c].slice(1);
            this.state = 'literal';
        } else {
            return this.fail();
        }
        this.out += c;
        return true;
    }

    private startKey(c: string): boolean {
        if (c !== '"') return this.fail();
        this.startString(true, false);
        this.out += c;
        return true;
    }

    private close(): boolean {
        this.out += this.stack.pop()?.kind === 'object' ? '}' : ']';
        this.endValue();
        return true;
    }

    private endValue(): void {
        this.state = this.stack.length ? 'commaOrClose' : 'passthrough';
    }

    private fail(): boolean {
        this.release();
        this.state = 'passthrough';
        return false;
    }

    private startString(isKey: boolean, matching: boolean): void {
        this.isKey = isKey;
        this.matching = matching;
        this.held = '';
        this.decoded = '';
        this.escape = 'none';
        this.state = 'string';
    }

    private stringChar(c: string): boolean {
        if (this.escape === 'unicode') {
            if (!HEX_DIGIT.test(c)) return this.fail();
            this.emit(c);
            this.unicodeDigits += c;
            if (this.unicodeDigits.length === UNICODE_ESCAPE_LENGTH) {
                this.escape = 'none';
                this.decode(String.fromCharCode(parseInt(this.unicodeDigits, 16)));
            }
            return true;
        }
        if (this.escape === 'backslash') {
            if (c === 'u') {
                this.escape = 'unicode';
                this.unicodeDigits = '';
                this.emit(c);
                return true;
            }
            if (!Object.hasOwn(SIMPLE_ESCAPES, c)) return this.fail();
            this.escape = 'none';
            this.emit(c);
            this.decode(SIMPLE_ESCAPES[c]);
            return true;
        }
        if (c === '"') {
            this.endString();
            return true;
        }
        if (c === '\\') {
            // Every escape decodes to at least one more character, so a complete stand-in can no longer match.
            if (this.matching && this.decoded.length === this.plan.standIn.length) this.release();
            this.escape = 'backslash';
            this.emit(c);
            return true;
        }
        this.emit(c);
        this.decode(c);
        return true;
    }

    private emit(c: string): void {
        if (this.matching) this.held += c;
        else this.out += c;
    }

    private decode(c: string): void {
        if (!this.isKey && !this.matching) return;
        this.decoded += c;
        if (this.matching && !this.plan.standIn.startsWith(this.decoded)) this.release();
    }

    private release(): void {
        this.out += this.held;
        this.held = '';
        this.matching = false;
    }

    private endString(): void {
        if (this.isKey) {
            const top = this.stack[this.stack.length - 1];
            top.childCandidates = withAnyOfBranches(top.candidates.flatMap(node => propertyNodesForKey(node, this.decoded)));
            this.out += '"';
            this.state = 'colon';
            return;
        }
        if (this.matching && this.decoded === this.plan.standIn) this.held = '';
        this.release();
        this.out += '"';
        this.endValue();
    }
}

/**
 * Passes every chunk on as it arrives, with non-thought text run through the restorer; text still held when
 * the input ends follows as one more chunk. An error from the input is rethrown without releasing held text.
 */
export async function* restoreEmptyEnums(
    chunks: AsyncIterable<LLMStreamChunk>,
    restorer: EmptyEnumRestorer
): AsyncGenerator<LLMStreamChunk> {
    for await (const chunk of chunks) {
        yield chunk.text === undefined || chunk.thought ? chunk : { ...chunk, text: restorer.push(chunk.text) };
    }
    const held = restorer.flush();
    if (held) yield { text: held };
}
