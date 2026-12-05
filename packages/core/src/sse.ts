/**
 * Yields the payload of every `data: ` line of a server-sent event stream, `[DONE]` excluded.
 * A last line without a trailing newline is still read.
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
        reader.releaseLock();
    }
}
