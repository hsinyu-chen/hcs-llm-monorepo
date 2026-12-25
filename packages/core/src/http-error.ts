/** An error answer of a server. Read `status` rather than checking for this class: the errors of a provider's SDK have it too. */
export class LLMHttpError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

/** The error for a failure that a server reported with `code`; it has a `status` when that is an HTTP code. */
export function reportedError(message: string, code: number | string | null | undefined): Error {
    const status = Number(code);
    return status >= 400 && status <= 599 ? new LLMHttpError(message, status) : new Error(message);
}
