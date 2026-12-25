import type { LLMFunctionCallDelta } from './llm-provider.js';

/** One tool call of a Chat Completions stream, as far as it has arrived. */
export interface StreamedToolCall {
    /** 0-based position among the calls of the response, in order of arrival. */
    position: number;
    id: string;
    name: string;
    argsBuffer: string;
}

/** An entry of `delta.tool_calls`. */
export interface ToolCallPiece {
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
}

/** The fields of a Chat Completions stream chunk that the providers read. */
export interface ChatCompletionChunk {
    choices?: {
        delta?: { content?: string | null; reasoning_content?: string | null; refusal?: string | null; tool_calls?: ToolCallPiece[] } | null;
        finish_reason?: string | null;
    }[];
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number } | null;
    } | null;
}

/**
 * Adds one piece to its call in `calls` (keyed by the server's index) and returns the delta to stream for it.
 * Nothing is returned until the name is known; the first delta then carries every argument piece received so far.
 */
export function addToolCallPiece(calls: Record<number, StreamedToolCall>, piece: ToolCallPiece): LLMFunctionCallDelta | undefined {
    const call = calls[piece.index ?? 0] ??= { position: Object.keys(calls).length, id: '', name: '', argsBuffer: '' };
    const streamedLength = call.name ? call.argsBuffer.length : 0;
    if (piece.id) call.id = piece.id;
    if (piece.function?.name) call.name = piece.function.name;
    if (piece.function?.arguments) call.argsBuffer += piece.function.arguments;
    if (!call.name) return undefined;
    return { index: call.position, name: call.name, argumentsDelta: call.argsBuffer.slice(streamedLength) };
}
