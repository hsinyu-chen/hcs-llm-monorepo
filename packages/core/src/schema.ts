/** A node of a JSON schema, keyword by keyword. */
export interface SchemaNode {
    [keyword: string]: unknown;
}

export function isSchemaNode(value: unknown): value is SchemaNode {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Calls `visit` for the node and every node under it (`properties`, `items`, `anyOf`, `$defs`), a parent before its children. */
export function visitSchema(schema: unknown, visit: (node: SchemaNode) => void): void {
    const seen = new Set<SchemaNode>();
    const enter = (value: unknown): void => {
        if (!isSchemaNode(value) || seen.has(value)) return;
        seen.add(value);
        visit(value);
        for (const named of [value['properties'], value['$defs']]) if (isSchemaNode(named)) Object.values(named).forEach(enter);
        enter(value['items']);
        if (Array.isArray(value['anyOf'])) value['anyOf'].forEach(enter);
    };
    enter(schema);
}

/** Whether the node has the key and an object may leave it out. */
export function isOptionalKey(node: SchemaNode, key: string): boolean {
    const { properties, required } = node;
    return isSchemaNode(properties) && Object.hasOwn(properties, key) && !(Array.isArray(required) && required.includes(key));
}

/**
 * A copy of `schema` for OpenAI-style structured output: every object with `properties` is closed and has
 * its `required`, in the order of the properties, and `title`, `description`, `default` and `$schema` are removed.
 */
export function prepareSchema<T>(schema: T): T {
    if (!schema || typeof schema !== 'object') return schema;
    const result: T = JSON.parse(JSON.stringify(schema));
    visitSchema(result, node => {
        const { properties } = node;
        if (isSchemaNode(properties)) {
            const required = Object.keys(properties).filter(key => !isOptionalKey(node, key));
            node['additionalProperties'] = false;
            node['required'] = required;
        }
        delete node['title'];
        delete node['description'];
        delete node['default'];
        delete node['$schema'];
    });
    return result;
}

/** What a value at one place of a JSON answer can be by the schema: every node that an `anyOf` or a `$ref` there leads to. */
export class SchemaPlace {
    readonly nodes: readonly SchemaNode[];

    private constructor(private readonly schema: object, starts: readonly unknown[]) {
        const nodes = new Set<SchemaNode>();
        const enter = (value: unknown): void => {
            if (!isSchemaNode(value) || nodes.has(value)) return;
            nodes.add(value);
            if (typeof value['$ref'] === 'string') enter(this.target(value['$ref']));
            if (Array.isArray(value['anyOf'])) value['anyOf'].forEach(enter);
        };
        starts.forEach(enter);
        this.nodes = [...nodes];
    }

    /** The place that `node`, a part of `schema`, describes; without a node, the whole answer. */
    static of(schema: object, node: unknown = schema): SchemaPlace {
        return new SchemaPlace(schema, [node]);
    }

    /** The elements, if the value is an array. */
    item(): SchemaPlace {
        return new SchemaPlace(this.schema, this.nodes.map(node => node['items']));
    }

    /** The value of `key`, if the value is an object. */
    member(key: string): SchemaPlace {
        return new SchemaPlace(this.schema, this.nodes.map(({ properties }) =>
            isSchemaNode(properties) && Object.hasOwn(properties, key) ? properties[key] : undefined));
    }

    private target(ref: string): unknown {
        const [start, ...path] = ref.split('/');
        if (start !== '#') return undefined;
        let value: unknown = this.schema;
        for (const part of path) {
            const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
            if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined;
            value = (value as SchemaNode)[key];
        }
        return value;
    }
}
