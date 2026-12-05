import type { LLMContent, LLMPart } from './llm-provider.js';

/**
 * Gives every tool call without an id the id `call_<m>_<k>` (the k-th call of the m-th model message),
 * and pairs the tool results without an id in the user message right after it with that message's
 * unanswered calls in order. Ids that are present are kept; a result left without a call keeps no id.
 * Returns new messages and leaves `contents` untouched.
 */
export function pairToolCallIds(contents: LLMContent[]): LLMContent[] {
    const result = contents.slice();
    let modelIndex = -1;
    for (let i = 0; i < result.length; i++) {
        if (result[i].role !== 'model') continue;
        modelIndex++;

        let callIndex = 0;
        const callIds: string[] = [];
        const parts = result[i].parts.map(p => {
            if (!p.functionCall) return p;
            const id = p.functionCall.id || `call_${modelIndex}_${callIndex}`;
            callIndex++;
            callIds.push(id);
            return id === p.functionCall.id ? p : { ...p, functionCall: { ...p.functionCall, id } };
        });
        if (callIds.length === 0) continue;
        result[i] = { ...result[i], parts };

        const next = result[i + 1];
        if (next?.role !== 'user') continue;
        const answered = new Set(next.parts.map(p => p.functionResponse?.id).filter(Boolean));
        const unanswered = callIds.filter(id => !answered.has(id));
        let changed = false;
        const nextParts = next.parts.map((p): LLMPart => {
            if (!p.functionResponse || p.functionResponse.id) return p;
            const id = unanswered.shift();
            if (!id) return p;
            changed = true;
            return { ...p, functionResponse: { ...p.functionResponse, id } };
        });
        if (changed) result[i + 1] = { ...next, parts: nextParts };
    }
    return result;
}
