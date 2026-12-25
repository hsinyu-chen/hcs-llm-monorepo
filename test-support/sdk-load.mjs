import { once } from 'node:events';
import { register } from 'node:module';
import { MessageChannel } from 'node:worker_threads';

/**
 * Holds the load of `sdkModule`, the module of a provider that imports the package `sdk`, in this process until `finish` lets it through, or fails it with `error`.
 * Call it before the provider is imported. A process loads a module once and remembers a failure, so each outcome needs
 * a test file of its own.
 */
export function holdSdkLoad(sdkModule, sdk) {
    const loads = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const { port1, port2 } = new MessageChannel();
    register('./sdk-load-hooks.mjs', {
        parentURL: import.meta.url,
        data: { sdkModule, sdk, loads, port: port2 },
        transferList: [port2]
    });
    return {
        /** Resolves when the load has started. */
        started: once(port1, 'message'),
        finish: (error = '') => port1.postMessage({ error }),
        /** How many files of the SDK have been loaded. */
        sdkFiles: () => loads[0],
        close: () => port1.close()
    };
}
