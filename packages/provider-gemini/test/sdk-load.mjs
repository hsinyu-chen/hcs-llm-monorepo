import { once } from 'node:events';
import { register } from 'node:module';
import { MessageChannel } from 'node:worker_threads';

export const SDK_MODULE = new URL('../dist/sdk.js', import.meta.url).href;

/**
 * Holds the load of the provider's SDK module in this process until `finish` lets it through, or fails it with `error`.
 * Call it before the provider is imported. A process loads a module once and remembers a failure, so each outcome needs
 * a test file of its own.
 */
export function holdSdkLoad() {
    const loads = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const { port1, port2 } = new MessageChannel();
    register('./sdk-load-hooks.mjs', {
        parentURL: import.meta.url,
        data: { sdkModule: SDK_MODULE, loads, port: port2 },
        transferList: [port2]
    });
    return {
        /** Resolves when the load has started. */
        started: once(port1, 'message'),
        finish: (error = '') => port1.postMessage({ error }),
        /** How many files of @google/genai have been loaded. */
        sdkFiles: () => loads[0],
        close: () => port1.close()
    };
}
