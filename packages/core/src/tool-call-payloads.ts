import type { LLMFunctionResponse } from './llm-provider.js';

/** Tool call arguments as an object; text that is not JSON comes back as `{ _raw }`. */
export function parseToolArguments(text: string): Record<string, unknown> {
    if (!text) return {};
    try { return JSON.parse(text); }
    catch { return { _raw: text }; }
}

/** A tool result for an OpenAI-style API: its call id (the tool name when it has no id) and its response as text. */
export function toolResultPayload(result: LLMFunctionResponse): { callId: string; output: string } {
    return {
        callId: result.id || result.name,
        output: typeof result.response === 'string' ? result.response : JSON.stringify(result.response)
    };
}
