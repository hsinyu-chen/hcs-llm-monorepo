import { assertImagesSendable, imageDataUrl, textsAndImages } from './images.js';
import type { LLMContent, LLMImage } from './llm-provider.js';
import { pairToolCallIds } from './tool-call-ids.js';
import { toolResultPayload } from './tool-call-payloads.js';

type ChatContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } };

interface ChatToolCall {
    id: string | undefined;
    type: 'function';
    function: { name: string; arguments: string };
}

export type ChatMessage =
    | { role: 'system'; content: string }
    | { role: 'user'; content: string | ChatContentPart[] }
    | { role: 'assistant'; content: string | null; tool_calls?: ChatToolCall[] }
    | { role: 'tool'; tool_call_id: string; content: string };

function userContent(pieces: (string | LLMImage)[]): string | ChatContentPart[] {
    if (pieces.length === 1 && typeof pieces[0] === 'string') return pieces[0];
    return pieces.map(piece => typeof piece === 'string'
        ? { type: 'text', text: piece }
        : { type: 'image_url', image_url: { url: imageDataUrl(piece) } });
}

/**
 * `contents` as OpenAI-style Chat Completions messages. Tool calls become `tool_calls` of the assistant message and each
 * tool result a message of its own before the other content; thinking is left out, since the format has no place for it.
 */
export function toChatMessages(systemInstruction: string, contents: LLMContent[]): ChatMessage[] {
    assertImagesSendable(contents);
    const messages: ChatMessage[] = [];
    if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });

    for (const { role, parts } of pairToolCallIds(contents)) {
        if (role === 'user') {
            for (const { functionResponse } of parts) {
                if (!functionResponse) continue;
                const { callId, output } = toolResultPayload(functionResponse);
                messages.push({ role: 'tool', tool_call_id: callId, content: output });
            }
            const pieces = textsAndImages(parts);
            if (pieces.length > 0) messages.push({ role: 'user', content: userContent(pieces) });
            continue;
        }

        const texts: string[] = [];
        const toolCalls: ChatToolCall[] = [];
        for (const { functionCall, text, thought } of parts) {
            if (thought) continue;
            if (functionCall) {
                toolCalls.push({
                    id: functionCall.id,
                    type: 'function',
                    function: { name: functionCall.name, arguments: JSON.stringify(functionCall.args ?? {}) }
                });
            } else if (text) {
                texts.push(text);
            }
        }
        if (texts.length === 0 && toolCalls.length === 0) continue;
        messages.push({
            role: 'assistant',
            content: texts.length > 0 ? texts.join('\n') : null,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
        });
    }
    return messages;
}
