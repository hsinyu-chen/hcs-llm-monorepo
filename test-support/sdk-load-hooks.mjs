// Module hooks for sdk-load.mjs, run on Node's hooks thread.
let sdkModule;
let sdk;
let loads;
let port;
let outcome;

export function initialize(data) {
    ({ sdkModule, sdk, loads, port } = data);
    outcome = new Promise(resolve => port.once('message', resolve));
}

export async function load(url, context, nextLoad) {
    if (url.includes(`/node_modules/${sdk}/`)) Atomics.add(loads, 0, 1);
    if (url === sdkModule) {
        port.postMessage('loading');
        const { error } = await outcome;
        if (error) throw new Error(error);
    }
    return nextLoad(url, context);
}
