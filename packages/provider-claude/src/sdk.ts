// The one module that imports values from @anthropic-ai/sdk. Only a dynamic import may load it, so the SDK stays out of a consumer's start-up bundle.
import Anthropic, { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import { prepareSchema } from '@hcs/llm-core';

export { APIConnectionError, APIError };

/** The key is the profile owner's own, so a browser may send it. Failures are reported at once instead of retried. */
export function createClient(apiKey: string, baseURL: string): Anthropic {
    return new Anthropic({ apiKey, baseURL, dangerouslyAllowBrowser: true, maxRetries: 0 });
}

/** The caller's schema as structured outputs take it: limits the API does not enforce become descriptions. */
export function outputSchema(schema: object): Record<string, unknown> {
    return { ...transformJSONSchema(prepareSchema(schema) as Parameters<typeof transformJSONSchema>[0]) };
}
