import type { ContentBlockParam, ImageBlockParam, RedactedThinkingBlockParam, ThinkingBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { assertImagesSendable, LLMContent, LLMImage, LLMPart, pairToolCallIds, toolResultPayload, withoutThoughtSignatures } from '@hcs/llm-core';

export interface ClaudeMessage {
    role: 'user' | 'assistant';
    content: ContentBlockParam[];
}

export type ThinkingParam = ThinkingBlockParam | RedactedThinkingBlockParam;

/** Marks the thinking blocks in `LLMPart.thoughtSignature` as this provider's. */
const SIGNATURE_PREFIX = 'claude:';

/** The thinking blocks that came before a tool call; the API wants them back exactly as they were. */
export function packThinking(blocks: readonly ThinkingParam[]): string | undefined {
    return blocks.length > 0 ? SIGNATURE_PREFIX + JSON.stringify(blocks) : undefined;
}

function unpackThinking(signature: string | undefined): ThinkingParam[] {
    return signature?.startsWith(SIGNATURE_PREFIX) ? JSON.parse(signature.slice(SIGNATURE_PREFIX.length)) : [];
}

/** The API refuses other characters, which the ids of another provider's calls can have. */
function toolUseId(id: string): string {
    return id.replace(/[^a-zA-Z0-9_-]/g, char => `_${char.charCodeAt(0).toString(16)}`);
}

function isSent(part: LLMPart): boolean {
    return !!part.functionCall || !!part.functionResponse || !!part.image || (!part.thought && !!part.text?.trim());
}

/**
 * Keeps the thinking of the tool loop in progress only: thinking is refused once the messages before it have changed.
 * A history without the user message that began the loop has been cut there, so it keeps none.
 */
function withLoopThinking(contents: LLMContent[]): LLMContent[] {
    const start = contents.map(c => c.role !== 'model' && !c.parts.some(p => p.functionResponse)).lastIndexOf(true);
    const kept = start < 0 ? [] : contents.slice(start);
    return [...withoutThoughtSignatures(contents.slice(0, contents.length - kept.length)), ...kept];
}

function mergeSameRole(contents: LLMContent[]): LLMContent[] {
    const merged: LLMContent[] = [];
    for (const { role, parts } of contents) {
        const last = merged.at(-1);
        const sentAs = role === 'model' ? 'model' : 'user';
        if (last?.role === sentAs) last.parts = [...last.parts, ...parts];
        else merged.push({ role: sentAs, parts });
    }
    return merged;
}

export function imageBlock({ mimeType, data }: LLMImage): ImageBlockParam {
    return { type: 'image', source: { type: 'base64', media_type: mimeType, data } };
}

function userBlocks(parts: LLMPart[]): ContentBlockParam[] {
    const results: ContentBlockParam[] = [];
    const others: ContentBlockParam[] = [];
    for (const { functionResponse, image, text } of parts) {
        if (functionResponse) {
            const { callId, output } = toolResultPayload(functionResponse);
            results.push({ type: 'tool_result', tool_use_id: toolUseId(callId), content: output });
        } else if (image) {
            others.push(imageBlock(image));
        } else if (text) {
            others.push({ type: 'text', text });
        }
    }
    return [...results, ...others];
}

function assistantBlocks(parts: LLMPart[]): ContentBlockParam[] {
    const blocks: ContentBlockParam[] = [];
    let isFirstCall = true;
    for (const { functionCall, thoughtSignature, text } of parts) {
        if (functionCall) {
            const thinking = unpackThinking(thoughtSignature);
            // A message begins with its thinking; the text comes after it.
            if (isFirstCall) blocks.unshift(...thinking);
            else blocks.push(...thinking);
            isFirstCall = false;
            blocks.push({ type: 'tool_use', id: toolUseId(functionCall.id ?? ''), name: functionCall.name, input: functionCall.args ?? {} });
        } else if (text) {
            blocks.push({ type: 'text', text });
        }
    }
    return blocks;
}

/**
 * `contents` as the Messages API takes them: alternating roles, a user message first, tool results before other content.
 * Thinking is only valid with the tools it was written for, so a request without tools goes without it.
 */
export function toMessages(contents: LLMContent[], hasTools: boolean): ClaudeMessage[] {
    assertImagesSendable(contents);
    const sent = contents.map(c => ({ ...c, parts: c.parts.filter(isSent) })).filter(c => c.parts.length > 0);
    const kept = hasTools ? withLoopThinking(sent) : withoutThoughtSignatures(sent);
    const messages = pairToolCallIds(mergeSameRole(kept)).map(({ role, parts }): ClaudeMessage =>
        role === 'model' ? { role: 'assistant', content: assistantBlocks(parts) } : { role: 'user', content: userBlocks(parts) });
    return messages[0]?.role === 'assistant' ? [{ role: 'user', content: [{ type: 'text', text: '…' }] }, ...messages] : messages;
}

/** The messages with a cache mark at their end, which holds for five minutes. */
export function markForCache(messages: ClaudeMessage[]): ClaudeMessage[] {
    return messages.map((message, i) => i < messages.length - 1 ? message : {
        ...message,
        content: message.content.map((block, j) => j < message.content.length - 1 ? block : { ...block, cache_control: { type: 'ephemeral' } })
    });
}
