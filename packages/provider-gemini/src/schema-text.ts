import type { Content } from '@google/genai';

/** How the API refuses a schema it cannot enforce. It publishes no limit, and the size it takes depends on what the schema holds. */
const TOO_LARGE = 'too many states for serving';

export function isSchemaTooLarge(error: unknown): boolean {
    return error instanceof Error && error.message.includes(TOO_LARGE);
}

/** Asks for the schema in words, as the last message of a request that does not enforce it. */
export function schemaMessage(schema: object): Content {
    return { role: 'user', parts: [{ text: `Answer with one JSON value that follows this JSON Schema, and nothing else:\n${JSON.stringify(schema)}` }] };
}
