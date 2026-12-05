/**
 * A copy of `schema` that OpenAI-style strict structured output accepts: every object with properties
 * is closed and requires all of them, and `title`, `description`, `default` and `$schema` are removed.
 */
export function prepareSchema<T>(schema: T): T {
    if (!schema || typeof schema !== 'object') return schema;
    const result = JSON.parse(JSON.stringify(schema));
    const process = (obj: any) => {
        if (obj.type === 'object' && obj.properties) {
            obj.additionalProperties = false;
            obj.required = Object.keys(obj.properties);
            for (const key in obj.properties) process(obj.properties[key]);
        } else if (obj.type === 'array' && obj.items) {
            process(obj.items);
        }
        delete obj.title;
        delete obj.description;
        delete obj.default;
        delete obj.$schema;
    };
    process(result);
    return result;
}
