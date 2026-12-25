import {
    isSchemaNode, JsonPiece, JsonScanner, LLMFunctionDeclaration, LLMStreamChunk, SchemaNode, SchemaPlace, TextEditor, visitSchema
} from '@hcs/llm-core';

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

export interface ToolParametersPlan {
    /** The caller's parameter schema, which the plan's nodes belong to. */
    readonly parameters: object;
    readonly plan: EmptyEnumPlan;
}

export interface ToolParametersRewrite {
    readonly tools: LLMFunctionDeclaration[];
    /** Keyed by tool name; only tools whose parameters were rewritten. */
    readonly plans: ReadonlyMap<string, ToolParametersPlan>;
}

const STAND_IN = '""';
const EMPTY_VALUE = '';

function isRewrittenPlace(place: SchemaPlace, plan: EmptyEnumPlan): boolean {
    return place.nodes.some(node => plan.rewritten.has(node));
}

/** Maps every value, returning the record itself when no value changes. */
function mapRecord(
    record: Readonly<Record<string, unknown>>,
    map: (value: unknown, key: string) => unknown
): Readonly<Record<string, unknown>> {
    const entries = Object.entries(record);
    const mapped = entries.map(([key, value]) => [key, map(value, key)] as const);
    // Object.fromEntries defines own data properties, so a key named `__proto__` stays a key.
    return mapped.some(([, value], i) => value !== entries[i][1]) ? Object.fromEntries(mapped) : record;
}

/** Maps every element, returning the array itself when no element changes. */
function mapArray(values: readonly unknown[], map: (value: unknown) => unknown): readonly unknown[] {
    const mapped = values.map(map);
    return mapped.some((value, i) => value !== values[i]) ? mapped : values;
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
    if (plan.rewritten.has(node) && Array.isArray(node['enum'])) {
        const values: unknown[] = node['enum'];
        changes['enum'] = values.map(value => value === EMPTY_VALUE ? plan.standIn : value);
    }
    const rebuildChild = (child: unknown): unknown => isSchemaNode(child) ? rebuild(child, plan, memo) : child;
    if (isSchemaNode(node['properties'])) {
        const properties = mapRecord(node['properties'], rebuildChild);
        if (properties !== node['properties']) changes['properties'] = properties;
    }
    if (isSchemaNode(node['items'])) {
        const items = rebuild(node['items'], plan, memo);
        if (items !== node['items']) changes['items'] = items;
    }
    if (Array.isArray(node['anyOf'])) {
        const anyOf = mapArray(node['anyOf'], rebuildChild);
        if (anyOf !== node['anyOf']) changes['anyOf'] = anyOf;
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
    // The SDK sends a schema with `$schema` in its JSON Schema field, a dialect this rewrite does not cover.
    if (!isSchemaNode(schema) || Object.hasOwn(schema, '$schema')) return { schema };

    const enumValues = new Set<unknown>();
    const rewritten = new Set<SchemaNode>();
    visitSchema(schema, node => {
        if (!Array.isArray(node['enum'])) return;
        const values: unknown[] = node['enum'];
        values.forEach(value => enumValues.add(value));
        if (values.includes(EMPTY_VALUE)) rewritten.add(node);
    });

    if (rewritten.size === 0) return { schema };
    const plan: EmptyEnumPlan = { standIn: pickStandIn(enumValues), rewritten };
    return { schema: rebuild(schema, plan, new Map()), plan };
}

/** Rewrites each tool's parameter schema on its own, so every tool has its own stand-in. */
export function rewriteToolParameters(tools: readonly LLMFunctionDeclaration[]): ToolParametersRewrite {
    const plans = new Map<string, ToolParametersPlan>();
    const rewrittenTools = tools.map(tool => {
        const { schema, plan } = rewriteEmptyEnums(tool.parameters);
        if (!plan) return tool;
        plans.set(tool.name, { parameters: tool.parameters, plan });
        return { ...tool, parameters: schema };
    });
    return { tools: rewrittenTools, plans };
}

/**
 * Scans streamed JSON text and turns a string value equal to the stand-in back into `""`, only where the
 * value's schema position is a rewritten enum. Everything else is emitted as received, as soon as received.
 */
export class EmptyEnumRestorer implements TextEditor {
    private readonly scanner: JsonScanner;
    private matching = false;
    private held = '';
    private decoded = '';

    constructor(schema: object, private readonly plan: EmptyEnumPlan) {
        this.scanner = new JsonScanner(schema);
    }

    /** Characters of raw text held back while they may still be a stand-in. */
    get pendingLength(): number {
        return this.held.length;
    }

    push(text: string): string {
        let out = '';
        for (const piece of this.scanner.scan(text)) out += this.matching ? this.match(piece) : this.pass(piece);
        return out;
    }

    flush(): string {
        const held = this.held;
        this.held = '';
        this.matching = false;
        return held;
    }

    private pass(piece: JsonPiece): string {
        if (piece.kind === 'start' && piece.raw === '"' && isRewrittenPlace(piece.place, this.plan)) {
            this.matching = true;
            this.decoded = '';
        }
        return piece.raw;
    }

    private match(piece: JsonPiece): string {
        const { standIn } = this.plan;
        if (piece.kind !== 'text') {
            if (piece.kind === 'end' && this.decoded === standIn) this.held = '';
            return this.flush() + piece.raw;
        }
        // Every escape decodes to at least one more character, so a complete stand-in can no longer match.
        const tooLong = piece.raw === '\\' && piece.decoded === '' && this.decoded.length === standIn.length;
        this.held += piece.raw;
        this.decoded += piece.decoded;
        return tooLong || !standIn.startsWith(this.decoded) ? this.flush() : '';
    }
}

function restoreValue(value: unknown, place: SchemaPlace, plan: EmptyEnumPlan): unknown {
    if (typeof value === 'string') {
        return value === plan.standIn && isRewrittenPlace(place, plan) ? EMPTY_VALUE : value;
    }
    if (Array.isArray(value)) {
        const items = place.item();
        return mapArray(value, element => restoreValue(element, items, plan));
    }
    if (isSchemaNode(value)) {
        return mapRecord(value, (member, key) => restoreValue(member, place.member(key), plan));
    }
    return value;
}

/** Turns a stand-in back into `""` wherever it sits at a rewritten enum position of the tool's parameters. */
function restoreToolArgs(args: Record<string, unknown>, tool: ToolParametersPlan): Record<string, unknown> {
    const place = SchemaPlace.of(tool.parameters);
    return mapRecord(args, (value, key) => restoreValue(value, place.member(key), tool.plan));
}

/** Passes every chunk on as it arrives, with the args of a call to a rewritten tool restored. */
export async function* restoreEmptyEnumArgs(
    chunks: AsyncIterable<LLMStreamChunk>,
    tools: ReadonlyMap<string, ToolParametersPlan>
): AsyncGenerator<LLMStreamChunk> {
    for await (const chunk of chunks) {
        const call = chunk.functionCall;
        const tool = call && tools.get(call.name);
        yield call && tool ? { ...chunk, functionCall: { ...call, args: restoreToolArgs(call.args, tool) } } : chunk;
    }
}
