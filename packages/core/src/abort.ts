/**
 * Waits for what `start` returns until `signal` aborts, then rejects with its reason; the work itself goes on, for
 * whoever else shares it. A signal that is already aborted rejects without calling `start`.
 */
export async function untilAborted<T>(start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    let onAbort = () => {};
    const aborted = new Promise<never>((_, reject) => { onAbort = () => reject(signal?.reason); });
    signal?.addEventListener('abort', onAbort);
    try {
        return await Promise.race([start(), aborted]);
    } finally {
        signal?.removeEventListener('abort', onAbort);
    }
}
