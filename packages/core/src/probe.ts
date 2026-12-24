import type { LLMProbeResult } from './llm-provider.js';

/** Covers the whole exchange, response body included. */
export const PROBE_TIMEOUT_MS = 10_000;

const SNIPPET_LENGTH = 300;

function firstCodePoints(text: string, count: number): string {
    let end = 0;
    for (let n = 0; n < count && end < text.length; n++) {
        end += text.codePointAt(end)! > 0xffff ? 2 : 1;
    }
    return text.slice(0, end);
}

type ProbeFailure = Extract<LLMProbeResult, { ok: false }>;

/**
 * A successful exchange carries the parsed body and the start of its text,
 * so a provider whose shape check fails can report 'not-this-server' with it.
 * A failed one carries the result to report, and the parsed body of a JSON
 * answer, so a provider can read its service's own error codes.
 */
export type ProbeJsonResult =
    | { ok: true; json: unknown; snippet: string }
    | { ok: false; failure: ProbeFailure; json?: unknown };

function canBeSent(headers: HeadersInit | undefined): boolean {
    try {
        new Headers(headers);
        return true;
    } catch {
        return false;
    }
}

function parsedJson(text: string): { json: unknown } | undefined {
    try {
        return { json: JSON.parse(text) };
    } catch {
        return undefined;
    }
}

/**
 * Sends one request and classifies the outcome for `LLMProvider.probe`.
 * The headers of a probe carry its key, so one that no request can carry is
 * reported as 'unauthorized' without a request.
 * Never rejects for a failed check; rejects with `signal.reason` when `signal` aborts.
 */
export async function probeJson(url: string, init: RequestInit = {}, signal?: AbortSignal): Promise<ProbeJsonResult> {
    if (signal?.aborted) throw signal.reason;
    if (!canBeSent(init.headers)) {
        // The error of the runtime can quote the key.
        return { ok: false, failure: { ok: false, reason: 'unauthorized', message: 'The key has a character that a request cannot carry' } };
    }

    const ac = new AbortController();
    const onAbort = () => ac.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(
        () => ac.abort(new Error(`No complete response within ${PROBE_TIMEOUT_MS} ms`)),
        PROBE_TIMEOUT_MS
    );
    // fetch implementations differ in whether an abort also fails a pending body read, so every await races it.
    const aborted = new Promise<never>((_, reject) => {
        ac.signal.addEventListener('abort', () => reject(ac.signal.reason), { once: true });
    });
    aborted.catch(() => {});

    try {
        let response: Response;
        let text: string;
        try {
            response = await Promise.race([fetch(url, { ...init, signal: ac.signal }), aborted]);
            text = await Promise.race([response.text(), aborted]);
        } catch (e) {
            if (signal?.aborted) throw signal.reason;
            return { ok: false, failure: { ok: false, reason: 'unreachable', message: e instanceof Error ? e.message : String(e) } };
        }

        const snippet = firstCodePoints(text, SNIPPET_LENGTH);
        const message = snippet || response.statusText || undefined;
        const body = parsedJson(text);
        if (!response.ok) {
            const reason = response.status === 401 || response.status === 403 ? 'unauthorized' : 'http';
            return { ok: false, failure: { ok: false, reason, status: response.status, message }, ...body };
        }
        return body ? { ok: true, ...body, snippet } : { ok: false, failure: { ok: false, reason: 'not-this-server', message } };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}
