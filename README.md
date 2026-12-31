# HCS LLM Provider Monorepo

A modular LLM provider management system built with a pure TypeScript core and an Angular UI layer.

## Overview

This repository provides a decoupled architecture for managing multiple LLM providers, including support for real-time progress tracking, automated model discovery, and centralized configuration management.

## Core Features

- **Prefill Progress Tracking**: Support for real-time prompt processing metrics including total tokens, processed tokens, and cache hits.
- **Automated Model Discovery**: Integrated logic for Llama.cpp to automatically fetch model aliases from the server props endpoint.
- **Reasoning Control**: Configuration support for thinking and reasoning levels for supported providers.
- **Centralized UI Styling**: Unified style inheritance for all provider configuration components via the settings orchestrator.
- **Image Input**: JPEG, PNG and WebP images in user messages, for every provider.
- **Multi-Profile Management**: Support for multiple independent configuration profiles persisted via IndexedDB.

## Upgrade notes

Changes after `8171382` (merge of #10) that a consumer can notice. A breaking change needs a change in the consumer's code, settings or runtime to keep working; a behavior change gives a different result with no change needed.

### Breaking changes

- **Explicit context caching is answered per model.** Gemini 4 models have no explicit cache: `GeminiProvider.getCapabilities(config)` reports `supportsContextCaching: false` for them, including a config with no `modelId` (the default is now a Gemini 4 model), and `createCache` returns `null` without a request. Decide whether to cache from `provider.getCapabilities(config)` rather than from a user setting alone. `LLMProviderRegistry.getCapabilities(name)` passes no config and keeps answering for the provider as a whole, so it cannot answer this.
- **`@google/genai` 3.x.** `@hcs/llm-provider-gemini` depends on `@google/genai` `^3.7.0` and pins the `v1beta` API, which the cache endpoints need. A consumer that compiles the package from source against its own copy of the SDK needs at least 3.3.0 (`ThinkingLevel.XHIGH`).
- **Node 22.** `@google/genai` 3.x requires Node 22 when the Gemini provider runs on Node.
- **`LLMTranslations.settings` has 33 more required keys**: `apiDefault`, `maxTokensIncludesReasoning`, `nativeToolCalls`, `nativeToolCallsAuto`, `nativeToolCallsYes`, `nativeToolCallsNo` and `nativeToolCallsHint`, and the texts that the provider forms had fixed in English: `baseUrl`, `apiKey`, `modelId`, `customModelId`, `customModelIdPlaceholder`, `choosePreset`, `listModels`, `serverModels`, `chooseModel`, `serverModelCount`, `refreshModel`, `refreshing`, `sampling`, `reasoning`, `enableThinking`, `reasoningEffort`, `reasoningBudget`, `extendedConfig`, `useChatTemplateKwargs`, `enableContextCache`, `enableContextCacheHint`, `promptCache`, `persistSlot`, `persistSlotHint` and `providerNotFound`, and `modelPrice` of the Claude form. A translation object built by spreading `DEFAULT_LLM_TRANSLATIONS` picks them up; one written out in full needs them added.
- **`LLMSettingsComponent.providers` is gone.** The settings component exposes `providerOptions`, a computed list of the registered providers; code that read `providers` reads `providerOptions`.
- **The "Native Tool Calls" field is part of `LLMSettingsComponent`**, below the provider's form and for every provider. `OpenAIConfigComponent` and `LlamaConfigComponent` no longer have it: a host that shows these forms without `LLMSettingsComponent` offers the choice itself, by writing `additionalSettings.supportsNativeToolCalls` (`true`, `false`, or unset for auto).
- **`countTokens` rejects when it cannot count.** `GeminiProvider.countTokens` answered 0 for a missing API key, a failed request and an answer without a count; it rejects now, as the llama.cpp provider does. Catch the rejection; a 0 is a real count, and no longer has to be treated as a failure. A class that implements `LLMProvider` should do the same.
- **`GeminiProvider.createCache` rejects when it cannot create the cache.** It answered `null` for a missing API key and a failed request too; `null` means only that the model has no explicit cache now. An answer without a cache name, which gave a cache with an empty name, rejects too. Catch the rejection: it is the original error, with the HTTP code in `status` when the API answered with one. A class that implements `LLMProvider` should do the same.
- **`OpenAIProvider` needs a base URL.** A blank one, which `isConfigured` already reported as not configured, went to `https://api.openai.com/v1` together with the key, even a key of another service. A generation rejects now without sending anything, and `probe` answers `unreachable`. A profile that relied on the default has to hold `https://api.openai.com/v1`. A base URL of only slashes counts as blank. `OpenAIResponsesProvider` keeps its default.
- **A response schema's `required` is honoured.** The llama.cpp provider and the two OpenAI providers required every key of a `responseSchema`, whatever its `required` said. A key that is not listed can now be missing from the answer, and an object without `required` has only such keys, as with the Gemini provider before. To keep requiring them, list every key. `prepareSchema` follows the same rule, and treats what is inside an `anyOf` like the rest: it closes the objects there and removes `title`, `description` and `default`.
- **`probeJson` keeps the result of a failed exchange in `failure`.** The helper of `@hcs/llm-core` for writing a `probe` returned the failure itself; it returns `{ ok: false, failure, json }` now, where `json` is the parsed body, if it is JSON. Code that did `if (!res.ok) return res;` returns `res.failure`.
- **`resolveLlamaReasoningEffort`, `LLAMA_DEFAULT_REASONING_EFFORT` and `OPENAI_DEFAULT_REASONING_EFFORT` are gone.** They answered only part of what a profile sends for thinking. Read `resolveLlamaThinking(config)` of `@hcs/llm-provider-llama-cpp` and `resolveOpenAIChatTemplateKwargs(config)` of `@hcs/llm-provider-openai` instead. With thinking on and no effort set, the first answers `medium`, and the second has the `reasoning_effort` `low` where it sends anything.

### Behavior changes

Gemini

- The default model is `gemini-4-hydrogen`; a config with no `modelId` moves to it, at a higher price than the previous default.
- The model list holds `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon` and the Gemini 3.x and 2.5 models still offered. Retired ids are gone from the list; a config that stores one is sent as an unlisted model.
- **Thinking is on when the profile does not set a level.** The request asks a listed model for `low`: `minimal`, the lowest level of some models, leaves most answers without thinking. Gemini 2.5 models receive the budget that stands for `low`, 4,096 tokens; without one they did not think. A profile that never set a level can start to think, and thinking counts towards `maxOutputTokens`. An unlisted model still gets no level. `resolveGeminiThinkingLevel(config, model)` tells which level a profile sends, and the settings component shows it. `xhigh` is sent where the model accepts it and lowered to the nearest allowed level elsewhere.
- `usageMetadata.candidates` counts the thinking, as it does with the other providers; the OpenAI-compatible one passes on what the server counts. It was only the answer, so output counts and costs came out too low with thinking on: 46 instead of 701 tokens for a short answer that took 655 of thinking.
- No penalties are sent: every listed model rejects them. Unlisted models older than 2.5 no longer get a default penalty of 0.2.
- An enum that contains the empty string is sent with a substitute value and restored in the response, so the schema no longer fails with 400.
- A response schema that the API refuses as too large to enforce (400, "too many states for serving") is sent again as text at the end of the messages, in JSON mode, and from then on right away for that model and schema. The answer is not enforced then, so check it. A request with tools still rejects, and so does every other error. `sendMessageStream` does not do this.
- A request that the API blocks (`promptFeedback.blockReason`) rejects with an `LLMRefusalError` of `@hcs/llm-core` that names the reason. It used to end like an empty answer. An answer that a filter stops partway still ends with the API's `finishReason`, such as `SAFETY`. `sendMessageStream` does not do this.
- Thought signatures written by another provider are dropped from the request; a returned `functionCall` carries its `id`.
- The Gemini settings component hides the cache switch for models without an explicit cache and has no penalty fields.
- `@google/genai` is loaded by the first request, not with the provider, so a bundler that splits dynamic imports puts it (about 450 kB minified) in a chunk of its own outside the start-up bundle. Aborting a generation during that load rejects at once. If the load fails, generation, `countTokens` and `createCache` reject with the browser's import error and the other cache methods answer as for any other failure; some browsers do not fetch the chunk again until the page is reloaded.
- `GeminiProvider.probe` tells whether the API key exists and which models generate content with it, in one request for the model list that generates nothing. The API does not check the project's tier or billing for this request, so a generation can still be refused. A key created moments ago can be reported as `unauthorized` for about a minute. A wrapper that offers `probe` only when the wrapped provider has it now offers it for Gemini too.

OpenAI

- **New provider: `OpenAIResponsesProvider`** (`providerName: 'openai-responses'`, settings component `OpenAIResponsesConfigComponent` under `settingsComponentId` `'openai-responses-settings'`), on the OpenAI Responses API. It needs an API key and keeps reasoning across tool calls. Use it for models on api.openai.com from GPT-5.4 onward, which cannot combine tools and reasoning on Chat Completions. Register it the same way as the other providers.
- The existing `'openai'` provider is shown as `OpenAI-compatible (Chat Completions)`. Its presets are `gpt-4o` and `gpt-4o-mini`; `DEFAULT_OPENAI_MODEL_ID` and `OPENAI_MODEL_PRESETS` are exported. A config that stores a removed preset is shown as a `Custom:` entry with the prices it holds.
- The settings dropdown lists only registered providers, plus a disabled entry for a stored provider that is not registered.
- The form of the OpenAI-compatible provider has a button that lists the server's models (`probe`) and a menu to pick one from. It sends nothing until the button is pressed. The placeholder of the base URL no longer looks like a default address.
- For a base URL of OpenAI's own API (`api.openai.com` and its regional addresses), the OpenAI-compatible provider sends the output cap as `max_completion_tokens`: its newer models answer 400 to `max_tokens`. Every other address still gets `max_tokens`.
- **Thinking is on when the profile does not set it.** With `useChatTemplateKwargs` on, the OpenAI-compatible provider sends `enable_thinking: true` unless `enableThinking` is stored as `false`, so a profile that never touched the switch starts to think, and many servers count the thinking towards `maxOutputTokens`. With `useChatTemplateKwargs` off it still sends nothing, and the server decides. `resolveOpenAIChatTemplateKwargs(config)` returns what a profile sends. The Responses provider still sends no effort when none is set; the API then uses `medium`.
- The token estimate of the two OpenAI providers takes each Chinese, Japanese or Korean character for one token, and four characters of other text for one. Chinese text used to come out at less than a third of the API's own count; in samples the estimate is now 3 to 16% too low for Chinese, 7% too high for English and code, 9 to 36% too high for Japanese and Korean, and 23% too low for a history made mostly of tool calls.
- `probe` reports a key with a character that no request can carry as `unauthorized`, without a `status` and without sending anything, instead of as `unreachable` with an error text that could contain the key.

- A refusal that the Responses API reports is thrown as an `LLMRefusalError` of `@hcs/llm-core`; the text is the same.
- The OpenAI-compatible provider throws a refusal that Chat Completions reports (`delta.refusal`) as an `LLMRefusalError` with the model's words, after the chunks of the stream. It used to end like an empty answer.
- The model id, the button that lists the server's models and their menu are one component now, `LLMModelFieldComponent` (`hcs-llm-model-field`) of `@hcs/llm-angular-common`, for any provider with a `probe`. A form of your own binds it with `[(modelId)]="config.settings.modelId"` and hears of a change in `(modelIdChange)`, written after the binding. The input has the id `llmModelId` instead of `openaiModel`, and the menu `llmServerModels` instead of `openaiServerModels`.

Claude

- **New provider: `ClaudeProvider`** of `@hcs/llm-provider-claude` (`providerName: 'claude'`), on the Anthropic Messages API, with the form `ClaudeConfigComponent` of `@hcs/llm-angular-ui-claude` under `settingsComponentId` `'claude-settings'`. Register it the same way as the other providers; nothing changes for a consumer that does not. A consumer that compiles the packages from source needs `@anthropic-ai/sdk` `^1.25.0`, which the first request loads, as with the Gemini SDK.
- It supports the models from version 5.6 on: Claude Sonnet 5.6, the default, and Claude Opus 5.6 are listed with their prices, and `probe` leaves older models out.
- A profile needs only an API key. Its other settings are `modelId`, `maxOutputTokens`, `baseUrl` and `additionalSettings.thinkingLevel` (`low`, `medium`, `high`, `xhigh`, `max`; unset leaves it to the API). The API takes no sampling settings, so none are sent.
- The system prompt is cached for an hour, and the messages of a request with tools for five minutes, so the next step of the loop reads them back. To profit, keep the system prompt the same from request to request. The usage does not tell how many tokens of `prompt` were written to the cache: these cost twice the input price for the system prompt and 1.25 times for the messages, so an estimate from it is too low.
- A schema is not sent together with tools.
- Thinking is passed on as a summary. For a request with tools, `thoughtSignature` of a `functionCall` chunk holds the thinking before the call: keep it on the part of the history, unchanged, until the loop has ended. The API ties it to everything that came before it: until the loop has ended, the system prompt, the tools and the earlier messages must stay as they were, or the request is refused with 400.
- Every call in the history needs its result in the next message, also a call that failed or was cancelled, and every result its call in the message before: do not cut a history between the two.
- A refusal is thrown as an `LLMRefusalError` after the usage chunk. An answer that ended by itself has the `finishReason` `stop` or `tool_calls`; `max_tokens` and other reasons are the API's own values, and unfinished tool calls are not sent then.

Images

- **A user message can hold images.** `LLMPart.image` (optional, `{ mimeType, data }`) is a JPEG, PNG or WebP image in base64, without a `data:` prefix. It needs a part of its own; the images and texts of a message are sent in the order of its parts, and those of earlier messages again with every request. Requests without an image are the same as before.
- An image in a model or system message, or in a part with other fields, rejects before the request is sent, and so does its count. What the service refuses, such as a picture that is too large or a model that takes none, rejects with its error. An OpenAI-compatible server that ignores images without an error cannot be told apart. llama-server reads JPEG and PNG by itself, but WebP only with ffmpeg or a built-in video decoder.
- `getCapabilities(config).supportsImageInput` is `true` for the Claude provider and for the listed models of the Gemini and Responses providers, and absent where the provider cannot tell. For llama.cpp ask `probe`: its result has `supportsImageInput`, `true` or `false`, for the loaded model when the server reports it.
- `countTokens` of the Gemini, Claude and llama.cpp providers counts images. For llama.cpp this needs a llama-server with `/v1/chat/completions/input_tokens`. The two OpenAI providers only estimate text, so they reject contents with an image.
- A provider of your own that does not know `image` leaves it out without a word. Call `assertImagesSendable(contents)` and send the images, or throw. `countableText` throws for contents with an image; `countableParts` gives the text and the images.

Tool calls

- `getCapabilities(config)` of the Gemini and Responses providers follows `supportsNativeToolCalls` and `supportsParallelToolCalls` in the profile's `additionalSettings`, as the OpenAI-compatible and llama.cpp providers already did; it used to answer `true` whatever the profile said. The settings editor shows the field for providers of your own as well: answer from `toolCallCapabilities(config, byDefault)` in their `getCapabilities` to give it an effect, and replace `nativeToolCallsHint` if one of them is off by default, since the default text says that Auto means Yes.
- The two OpenAI providers and the llama.cpp provider pair tool calls and results that carry no id by position, so such histories no longer lose the pairing. A result without an id takes the next call of the preceding model turn that no result has claimed by id.
- The OpenAI-compatible provider reads a final stream line that has no trailing newline, as the llama.cpp provider already did.
- `countTokens` of the llama.cpp and OpenAI-compatible providers counts tool calls and tool results too, so the number for a history with them is higher now. It no longer counts thinking, which these providers do not send back.
- `@hcs/llm-core` exports the helpers the providers share: `readSseData`, `readSseJson`, `prepareSchema`, `visitSchema`, `SchemaPlace`, `JsonScanner`, `editText`, `toolCallCapabilities`, `pairToolCallIds`, `addToolCallPiece`, `parseToolArguments`, `toolResultPayload`, `countableText`, `countableParts`, `toChatMessages`, `assertImagesSendable`, `textsAndImages`, `imageDataUrl`, `untilAborted`, `withoutThoughtSignatures`, `nearestLevel`, `profileRates`, `blankToUndefined` and `withoutKey`.
- `LLMStreamChunk.functionCallDelta` (optional, `{ index, name, argumentsDelta }`) streams the argument JSON of a tool call while the model writes it, from the two OpenAI providers, the Claude provider and the llama.cpp provider. It is for progress display and monitoring: a piece can be incomplete JSON, or empty when only the name has arrived. `index` is the 0-based position of the call in the response. The complete `functionCall` chunk still follows and is the only thing to execute. The Gemini API delivers whole calls, so the Gemini provider never emits it.
- A model turn with neither text nor tool calls, such as a thinking-only turn, is left out of the request by the OpenAI-compatible and llama.cpp providers instead of being sent as an empty assistant message.

Response schemas

- A key that is not in `required` works on every provider. OpenAI's strict mode has no optional keys, so the two OpenAI providers ask for them as `null` and take these nulls out of the streamed text; a key whose own schema allows `null` can arrive as `null`. Where optional keys come among the others is up to the provider: llama.cpp writes the required keys first, and Gemini sorts optional ones by name unless the schema has `$defs` or `$ref`.
- `$defs` and `$ref` (within the schema) work on every provider. Gemini gets such a schema in its `responseJsonSchema` field.
- OpenAI accepts a schema with an `anyOf` below the root now; it rejected the objects in it, which were not closed. A schema whose root is an `anyOf` is still rejected.

Stream chunks

- Leaving the stream of the two OpenAI providers, the Claude provider or the llama.cpp provider before its end, by `break` or an error of your own, closes the connection. Only an abort did so before, and the server went on writing.
- The OpenAI-compatible and llama.cpp providers emit `finishReason`, as the Gemini and Responses providers do. It is the server's raw value (`stop`, `length`, `tool_calls`, …), not normalized across providers, and comes once per response, after the complete `functionCall` chunks, in a chunk that has nothing else but may have `usageMetadata` with llama.cpp. Read the stream to its end all the same: usage can follow, and the llama.cpp provider saves its slot snapshot after the last chunk.
- A chunk can carry only `functionCallDelta` or only `finishReason`, and from the Claude provider nothing at all, which says that the model is still working. A consumer that ignores chunks without the fields it reads needs no change.
- An error that an OpenAI-style server reports inside a stream that has already begun (`data: {"error": …}`) makes the generator of the two OpenAI providers and the llama.cpp provider throw, with the server's code and message, after the chunks that came before it. The error used to be ignored, so the reply just ended early, or empty. Tool calls that were not finished are not sent, and the llama.cpp provider saves no slot snapshot. llama-server builds from before llama.cpp #16109 (September 2025) send the error in another form, which is still ignored.
- When a server answers with an error, the error that the two OpenAI providers and the llama.cpp provider throw has the HTTP code in `status` (`LLMHttpError` of `@hcs/llm-core`), as the Gemini SDK's errors do; so has an error inside a stream whose code is an HTTP one. The texts still hold the code. Read `status` rather than checking for the class, which the Gemini SDK does not use.
- The two OpenAI providers replace the profile's key by `•••` where the service quotes it in an error answer, for `probe` as well.
- The OpenAI-compatible provider no longer logs a failed or aborted generation; it wrote `OpenAI generation failed` to the console for both. The error reaches the caller as before. The llama.cpp provider no longer warns about a slot restore or save that the caller's own abort cut off, and no longer logs a token count that failed or the text of a server's error answer, which can quote the prompt. The error it throws holds that text, so a caller that logs the error still writes it. It still warns when the system prompt of a request cannot be counted, as the request goes on, with only the status of an error answer.

llama.cpp

- **Thinking is on when the profile does not set it**, with the medium budget, which is 4,096 tokens instead of 2,048, also for a profile that stores `medium`. Only a stored `enableThinking: false` turns it off, so a profile that never touched the switch starts to think. Thinking counts towards `maxOutputTokens`: a small limit can be used up before the answer begins. A model whose chat template knows no thinking answers as before. `resolveLlamaThinking(config)` returns the effort a profile sends, or `undefined` when thinking is off. Two limits of older llama-server builds matter more now: before llama.cpp `5d44db6008` (May 2026) a request that ends with a model message is refused with 400 while thinking is on, and before July 2026 `reasoning_budget_tokens` is unknown, so the thinking has no limit.
- The provider swaps chat snapshots in and out of slot 0. `createCache`, `getCache` and `deleteCache` touch only the provider's own record; `deleteAllCaches` deletes nothing on the server and returns 0.
- The provider does not queue requests for slot 0. Send one request at a time to each server for snapshot swapping to pay off.
- "Persist Slot to Disk" is on when unset, so a profile that never touched it starts writing slot files on the server (each as large as the chat's state). A server started without `--slot-save-path` only logs a warning and generation goes on.
- `countTokens` rejects when `/tokenize` answers without a token list, instead of answering 0. A failed count no longer leaves an unhandled rejection beside the one the caller handles.
- Aborting `generateContentStream` or `getNextTokenCandidates` rejects at once while the server has not answered `/props` or `/tokenize` yet; it took up to 10 seconds for each of them. The request itself goes on for the other callers that share it.
- `LLMProvider.getNextTokenCandidates` (optional) returns the most likely first tokens of an answer with their log probabilities, in one request that generates one token. Use it to let a model choose among short labels and read how sure it is. Only the llama.cpp provider has it: check for the method, since there is no capability flag, and a class that wraps a provider has to pass it on. It rejects when the server returns no probabilities. The probabilities are those before sampling settings apply; the snapshot fields of `LLMGenerateConfig` work the same here. With thinking on, as it is for a profile that does not set it, the first token can belong to the thinking.
- A generation reports its usage with every token: the request asks for `timings_per_token`, so `usageMetadata.candidates`, the tokens written so far, and `completionSpeed`, their average speed, are there while the answer is written and not only at the end. Take the latest of each, do not add them up; `completionSpeed` is 0 until there is a speed to tell. The usage is on the last chunk of what the server sends for a token, so a chunk with `text` or `finishReason` can have `usageMetadata` too, as with Gemini.
- `promptSpeed` leaves out the tokens that come from the cache while the prompt is read. With a cached start it was far too high until the answer ended. While the prompt is read it is not there before a quarter of a second: the first count of the server, of a few tokens, gave speeds that are not real.
- `LLMGenerateConfig.cacheLane` gives a side line of prompts its own snapshot file on the server, in the same size class as the chat's file; llama-server has no API to delete it. `LLMGenerateConfig.cachedContentReadOnly` uses a snapshot without writing back to it; only for a request that continues that snapshot's conversation, otherwise the next generation of that snapshot skips its restore and recomputes past the point where they differ.

Storage

- `save` and `delete` of `BrowserIndexedDBStorage` resolve once the change is committed, and reject when the commit or the reading of the new list for the listeners fails. They resolved with nothing stored when the commit failed, and never settled when that reading failed.

Settings editor

- `showPricing` set to `false` hides the price fields of the provider forms too, not only the estimate. The fields are one component, `LLMPriceFieldsComponent` (`hcs-llm-price-fields`) of `@hcs/llm-angular-common`, which now needs `@angular/forms`. The form of a provider of your own can include it, with `[(inputPrice)]`, `[(cacheInputPrice)]` and `[(outputPrice)]` bound to its settings and `(configChanged)` to hear of a change, or read the `LLM_SHOW_PRICING` token. The inputs have the ids `llmInputPrice`, `llmCacheInputPrice` and `llmOutputPrice` in every form.
- The editor sets its own text colour, so labels no longer take the colour of the host page. Texts, placeholders and the primary button that were below a contrast of 4.5:1 are above it.
- Changing the provider of a profile starts with blank settings for the new one, apart from its default model. The settings used to come along, so the key and address entered for one service were sent to and stored for another. Going back to a provider before saving or cancelling brings back what was entered for it; saving stores only the provider on screen. A host that keeps fields of its own in `additionalSettings` finds them gone after such a change.
- A failed load, save or delete of the profiles is shown in the editor, with the browser's text; it used to reach only the console. A failed save leaves the editor open.
- The connection test shows the answer without the thinking before it, waits 60 seconds instead of 10, and reports an answer that holds only thinking as empty.
- On a screen up to 480 px wide the labels stand above their fields.
- The key fields carry `autocomplete="new-password"`, so a browser does not fill in a saved password. It can still offer to save or generate one.

## Module Structure

### Core (Logic Layer)
- `@hcs/llm-core`: Interfaces, provider registry, manager, and base storage logic.
- `@hcs/llm-provider-gemini`: Logic for Google Gemini integration.
- `@hcs/llm-provider-openai`: Logic for the OpenAI Responses API and for OpenAI-compatible Chat Completions endpoints.
- `@hcs/llm-provider-claude`: Logic for Claude through the Anthropic Messages API.
- `@hcs/llm-provider-llama-cpp`: Logic for Llama.cpp server integration.

### Angular (UI Layer)
- `@hcs/llm-angular-common`: Shared tokens for translations and portals, and the model and price fields of the provider forms.
- `@hcs/llm-angular-settings`: The primary settings orchestrator component.
- `@hcs/llm-angular-ui-*`: Specific configuration UI fragments for each provider.

## Usage Guide

### 1. Provider and Storage Setup
Inject the core services into your Angular application:

```typescript
// app.config.ts
export const appConfig: ApplicationConfig = {
  providers: [
    { provide: ILLMStorage, useClass: BrowserIndexedDBStorage },
    { 
      provide: LLM_TRANSLATIONS, 
      useValue: {
        ...DEFAULT_LLM_TRANSLATIONS,
        settings: {
          ...DEFAULT_LLM_TRANSLATIONS.settings,
          presetModel: 'Custom Model Label'
        }
      }
    }
  ]
};
```

### 2. UI Integration
Include the settings component in your template:

```html
<!-- settings.page.html -->
<hcs-llm-settings></hcs-llm-settings>
```

### 3. Profile Management
Configuration profiles are managed via the `LLMStorage` interface.
- **Independent Profiles**: Each profile maintains its own credentials, endpoints, and provider-specific settings.
- **Dynamic Retrieval**: Use `LLMManager.getProviderByConfigId(id)` to retrieve the corresponding provider instance for a specific profile.
- **Styles**: Provider UI components utilize shared classes (`.provider-fields`, `.form-group`) defined in the settings package for visual consistency.

## Usage Metadata

Providers return detailed metrics for prompt processing:

```typescript
// LLMUsageMetadata
{
  promptProgress: number;   // Value between 0 and 1
  promptTotal: number;      // Total prompt tokens
  promptProcessed: number;  // Tokens processed so far
  promptCache: number;     // Tokens served from cache
}
```

## Development

```bash
# Build all packages
npm run build --workspaces

# Run the playground environment
cd packages/playground
npm start
```

---

## Customization

### 1. Internationalization (i18n)
The UI components use the `LLM_TRANSLATIONS` token. You can provide a custom implementation in your application configuration:

```typescript
import { LLM_TRANSLATIONS, DEFAULT_LLM_TRANSLATIONS } from '@hcs/llm-angular-common';

const customTranslations = {
  ...DEFAULT_LLM_TRANSLATIONS,
  settings: {
    ...DEFAULT_LLM_TRANSLATIONS.settings,
    modelId: 'Custom Model Label'
  }
};

providers: [
  { provide: LLM_TRANSLATIONS, useValue: customTranslations }
]
```

### 2. Storage Backend
The core logic relies on the `ILLMStorage` interface. The default implementation is `BrowserIndexedDBStorage`, but it can be replaced with any class implementing the required methods (`getAll`, `getById`, `save`, `delete`):

```typescript
import { ILLMStorage } from '@hcs/llm-core';

export class MyCustomStorage implements ILLMStorage {
  // Implement interface methods
}

providers: [
  { provide: ILLMStorage, useClass: MyCustomStorage }
]
```

## License

[MIT](LICENSE)
