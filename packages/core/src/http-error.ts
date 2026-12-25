/** An error answer of a server. Read `status` rather than checking for this class: the errors of a provider's SDK have it too. */
export class LLMHttpError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

/** The model declined to answer: sending the same request again will most likely end the same way. */
export class LLMRefusalError extends Error {
    override readonly name = 'LLMRefusalError';
}

/** A service can quote the key it refuses, and error texts end up on screens and in logs. */
export function withoutKey(text: string, apiKey: string): string {
    return apiKey ? text.replaceAll(apiKey, '•••') : text;
}

/** The error for a failure that a server reported with `code`; it has a `status` when that is an HTTP code. */
export function reportedError(message: string, code: number | string | null | undefined): Error {
    const status = Number(code);
    return status >= 400 && status <= 599 ? new LLMHttpError(message, status) : new Error(message);
}
