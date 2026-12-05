import type { LLMContent } from './llm-provider.js';

/** A copy of `contents` without any part's `thoughtSignature`, for `LLMProvider.getPreview`. */
export function withoutThoughtSignatures(contents: LLMContent[]): LLMContent[] {
    return contents.map(content => ({
        ...content,
        parts: content.parts.map(part => {
            const newPart = { ...part };
            delete newPart.thoughtSignature;
            return newPart;
        })
    }));
}
