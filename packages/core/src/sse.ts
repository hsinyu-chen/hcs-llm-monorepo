import { reportedError } from './http-error.js';

/**
 * Yields the payload of every `data: ` line of a server-sent event stream, `[DONE]` excluded.
 * A last line without a trailing newline is still read. A caller that stops before the end closes the connection.
 */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (value) buffer += decoder.decode(value, { stream: true });
            if (done && buffer.trim()) buffer += '\n';

            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed === 'data: [DONE]' || !trimmed.startsWith('data: ')) continue;
                yield trimmed.slice(6);
            }
            if (done) break;
        }
    } finally {
        reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

/** What an OpenAI-style server puts into `error`; some send only the text. */
type StreamError = string | { code?: number | string | null; message?: string };

/**
 * Yields the JSON object of every data line of a server-sent event stream; a payload that is not one is skipped.
 * Throws at a payload with an `error`, the way an OpenAI-style server reports a failure once the stream has begun:
 * the message holds the server's text, and its code in parentheses when it gave one. An HTTP code is in `status` too.
 */
export async function* readSseJson<T extends object>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
    for await (const payload of readSseData(body)) {
        const data = parseObject<T>(payload);
        if (!data) continue;
        const { error }: { error?: StreamError | null } = data;
        if (error) throw streamError(error);
        yield data;
    }
}

function parseObject<T extends object>(text: string): T | undefined {
    try {
        const value = JSON.parse(text);
        return typeof value === 'object' && value !== null ? value : undefined;
    } catch {
        return undefined;
    }
}

function streamError(error: StreamError): Error {
    const { code, message } = typeof error === 'string' ? { code: undefined, message: error } : error;
    return reportedError(`The server stopped the reply with an error${code ? ` (${code})` : ''}: ${message || JSON.stringify(error)}`, code);
}
