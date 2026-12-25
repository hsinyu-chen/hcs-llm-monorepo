import type { LLMContent, LLMPart } from './llm-provider.js';
import { toolResultPayload } from './tool-call-payloads.js';

function textOf({ functionCall, functionResponse, thought, text }: LLMPart): string | undefined {
    if (functionCall) return `${functionCall.name} ${JSON.stringify(functionCall.args ?? {})}`;
    if (functionResponse) return toolResultPayload(functionResponse).output;
    return thought ? undefined : text;
}

/**
 * `contents` as one text, for a provider that counts the tokens of a text: the texts, the tool calls and the tool results.
 * Thinking is left out, since a request carries at most that of the tool loop in progress.
 */
export function countableText(contents: LLMContent[]): string {
    return contents.flatMap(c => c.parts).map(textOf).filter(Boolean).join('\n');
}
