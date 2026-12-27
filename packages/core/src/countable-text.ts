import { assertImagesSendable } from './images.js';
import type { LLMContent, LLMImage, LLMPart } from './llm-provider.js';
import { toolResultPayload } from './tool-call-payloads.js';

function textOf({ functionCall, functionResponse, thought, text }: LLMPart): string | undefined {
    if (functionCall) return `${functionCall.name} ${JSON.stringify(functionCall.args ?? {})}`;
    if (functionResponse) return toolResultPayload(functionResponse).output;
    return thought ? undefined : text;
}

/**
 * `contents` as one text and the images, for a provider that counts them as one message: the texts, the tool calls and
 * the tool results. Thinking is left out, since a request carries at most that of the tool loop in progress.
 * Throws for an image that no request can carry.
 */
export function countableParts(contents: LLMContent[]): { text: string; images: LLMImage[] } {
    assertImagesSendable(contents);
    const parts = contents.flatMap(c => c.parts);
    return {
        text: parts.map(textOf).filter(Boolean).join('\n'),
        images: parts.flatMap(({ image }) => image ?? [])
    };
}

/** The text of `countableParts`, for a provider that counts only text; throws when there is an image. */
export function countableText(contents: LLMContent[]): string {
    const { text, images } = countableParts(contents);
    if (images.length > 0) throw new Error('This provider cannot count the tokens of an image.');
    return text;
}
