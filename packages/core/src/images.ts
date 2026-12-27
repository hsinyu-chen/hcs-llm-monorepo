import type { LLMContent, LLMImage, LLMPart } from './llm-provider.js';

/** Throws for an image that no provider can send: one outside a user message, or one that shares its part. */
export function assertImagesSendable(contents: LLMContent[]): void {
    for (const { role, parts } of contents) {
        for (const { image, ...others } of parts) {
            if (!image) continue;
            if (role !== 'user') throw new Error(`An image can only be sent in a user message, not in a ${role} message.`);
            if (Object.values(others).some(value => value !== undefined)) throw new Error('An image needs a message part of its own.');
        }
    }
}

/** The texts and images of a user message in order; neighbouring texts are one, joined by a line break. */
export function textsAndImages(parts: LLMPart[]): (string | LLMImage)[] {
    const pieces: (string | LLMImage)[] = [];
    for (const { functionResponse, image, text } of parts) {
        if (image) {
            pieces.push(image);
        } else if (text && !functionResponse) {
            const last = pieces.at(-1);
            if (typeof last === 'string') pieces[pieces.length - 1] = `${last}\n${text}`;
            else pieces.push(text);
        }
    }
    return pieces;
}

export function imageDataUrl({ mimeType, data }: LLMImage): string {
    return `data:${mimeType};base64,${data}`;
}
