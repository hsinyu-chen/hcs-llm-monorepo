import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LlamaCppProvider } from '../dist/index.js';

const CONTENTS = [{ role: 'user', parts: [{ text: 'Hello' }] }];

const SSE_EVENTS = [
    'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":" there"}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n'
];

const encoder = new TextEncoder();

let originalFetch;
let originalWarn;
let originalError;
/** Slot requests as `<action> <filename>` and chat requests as `generate`, in send order. */
let calls;
let fetchCount;
let unexpected;
let warnings;
let respondSlot;
let respondChat;

function abortReason(signal) {
    return signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

/** Settles like fetch: rejects when the signal aborts while the response is pending. */
function honorSignal(signal, produce) {
    return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(abortReason(signal)), { once: true });
        Promise.resolve().then(produce).then(resolve, reject);
    });
}

/** An SSE response whose body errors when the signal aborts; `stallAfter` stops sending after that many events. */
function sseResponse(signal, { stallAfter } = {}) {
    const events = stallAfter === undefined ? SSE_EVENTS : SSE_EVENTS.slice(0, stallAfter);
    const body = new ReadableStream({
        start(controller) {
            signal?.addEventListener('abort', () => {
                try { controller.error(abortReason(signal)); } catch { /* already closed */ }
            }, { once: true });
            for (const event of events) controller.enqueue(encoder.encode(event));
            if (stallAfter === undefined) controller.close();
        }
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

beforeEach(() => {
    calls = [];
    fetchCount = 0;
    unexpected = [];
    warnings = [];
    respondSlot = () => Response.json({});
    respondChat = signal => sseResponse(signal);
    originalFetch = globalThis.fetch;
    originalWarn = console.warn;
    originalError = console.error;
    console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
    console.error = () => {};
    globalThis.fetch = async (input, init = {}) => {
        fetchCount++;
        const url = new URL(String(input));
        if (init.signal?.aborted) throw abortReason(init.signal);
        if (url.pathname === '/props') return Response.json({});
        if (url.pathname === '/slots/0') {
            const action = url.searchParams.get('action');
            const { filename } = JSON.parse(init.body);
            calls.push(`${action} ${filename}`);
            return honorSignal(init.signal, () => respondSlot(action, filename));
        }
        if (url.pathname === '/v1/chat/completions') {
            calls.push('generate');
            return honorSignal(init.signal, () => respondChat(init.signal));
        }
        unexpected.push(String(input));
        throw new Error(`Unexpected fetch: ${input}`);
    };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    console.error = originalError;
    LlamaCppProvider.invalidatePropsCache();
    assert.deepEqual(unexpected, []);
});

function start(baseUrl, { name, settings, signal } = {}) {
    return new LlamaCppProvider().generateContentStream(
        { baseUrl, modelId: 'm', additionalSettings: settings },
        CONTENTS,
        '',
        { cachedContentName: name, signal }
    );
}

async function generate(baseUrl, options) {
    const chunks = [];
    for await (const chunk of start(baseUrl, options)) chunks.push(chunk);
    return chunks;
}

function takeCalls() {
    const taken = calls;
    calls = [];
    return taken;
}

async function flush() {
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
}

async function waitFor(predicate) {
    for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    throw new Error('condition not reached');
}

const RESTORE_GENERATE_SAVE = ['restore A', 'generate', 'save A'];

describe('LlamaCppProvider slot snapshots', () => {
    it('restores the snapshot after getCache, then generates and saves it', async () => {
        const url = 'http://get-cache.test';
        await new LlamaCppProvider().getCache({ baseUrl: url, modelId: 'm' }, 'A');
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('skips the restore when slot 0 already holds the snapshot', async () => {
        const url = 'http://repeat.test';
        await generate(url, { name: 'A' });
        takeCalls();
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), ['generate', 'save A']);
    });

    it('restores again after a generation without a snapshot', async () => {
        const url = 'http://interleaved.test';
        await generate(url, { name: 'A' });
        await generate(url);
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), [...RESTORE_GENERATE_SAVE, 'generate', ...RESTORE_GENERATE_SAVE]);
    });

    it('keeps the cache methods offline, and the next generation restores after each of them', async () => {
        const url = 'http://cache-methods.test';
        const config = { baseUrl: url, modelId: 'm' };
        const provider = new LlamaCppProvider();
        const created = await provider.createCache(config, 'm', '', [], 60);
        assert.equal(fetchCount, 0);
        await generate(url, { name: created.name });
        assert.deepEqual(takeCalls(), [`restore ${created.name}`, 'generate', `save ${created.name}`]);

        for (const [method, call] of [
            ['createCache', () => provider.createCache(config, 'm', '', [], 60)],
            ['getCache', () => provider.getCache(config, created.name)],
            ['deleteCache', () => provider.deleteCache(config, created.name)],
            ['deleteAllCaches', () => provider.deleteAllCaches(config)]
        ]) {
            const before = fetchCount;
            const result = await call();
            assert.equal(fetchCount, before, method);
            if (method === 'deleteAllCaches') assert.equal(result, 0);
            if (method === 'getCache') assert.notEqual(result, null);
            await generate(url, { name: created.name });
            assert.deepEqual(takeCalls(), [`restore ${created.name}`, 'generate', `save ${created.name}`], method);
        }
    });

    it('saves nothing when the caller aborts mid-stream, and restores before the next generation', async () => {
        const url = 'http://abort-mid-stream.test';
        await generate(url, { name: 'A' });
        takeCalls();
        respondChat = signal => sseResponse(signal, { stallAfter: 1 });
        const ac = new AbortController();
        const stream = start(url, { name: 'A', signal: ac.signal });
        assert.deepEqual((await stream.next()).value, { text: 'Hi' });
        ac.abort();
        await assert.rejects(stream.next(), { name: 'AbortError' });
        assert.deepEqual(takeCalls(), ['generate']);

        respondChat = signal => sseResponse(signal);
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('saves nothing when the caller aborts after the whole body was read, and restores before the next generation', async () => {
        const url = 'http://abort-after-body.test';
        await generate(url, { name: 'A' });
        takeCalls();
        respondChat = () => new Response(new ReadableStream({
            start(controller) {
                for (const event of SSE_EVENTS) controller.enqueue(encoder.encode(event));
                controller.close();
            }
        }));
        const ac = new AbortController();
        const stream = start(url, { name: 'A', signal: ac.signal });
        assert.deepEqual((await stream.next()).value, { text: 'Hi' });
        assert.deepEqual((await stream.next()).value, { text: ' there' });
        ac.abort();
        assert.equal((await stream.next()).done, true);
        assert.deepEqual(takeCalls(), ['generate']);

        respondChat = signal => sseResponse(signal);
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('saves nothing when the generation answers an error status, and restores before the next generation', async () => {
        const url = 'http://chat-error.test';
        await generate(url, { name: 'A' });
        takeCalls();
        respondChat = () => new Response('busy', { status: 503 });
        await assert.rejects(generate(url, { name: 'A' }), /503/);
        assert.deepEqual(takeCalls(), ['generate']);

        respondChat = signal => sseResponse(signal);
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('saves nothing when the stream body fails midway, and restores before the next generation', async () => {
        const url = 'http://body-error.test';
        await generate(url, { name: 'A' });
        takeCalls();
        respondChat = () => {
            let pulls = 0;
            return new Response(new ReadableStream({
                pull(controller) {
                    if (pulls++ === 0) controller.enqueue(encoder.encode(SSE_EVENTS[0]));
                    else controller.error(new Error('connection reset'));
                }
            }));
        };
        await assert.rejects(generate(url, { name: 'A' }), /connection reset/);
        assert.deepEqual(takeCalls(), ['generate']);

        respondChat = signal => sseResponse(signal);
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('saves nothing when the caller stops reading early, and restores before the next generation', async () => {
        const url = 'http://early-return.test';
        await generate(url, { name: 'A' });
        takeCalls();
        const stream = start(url, { name: 'A' });
        assert.deepEqual((await stream.next()).value, { text: 'Hi' });
        await stream.return();
        assert.deepEqual(takeCalls(), ['generate']);

        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('keeps the record after a failed save, so the next generation does not restore', async () => {
        const url = 'http://save-error.test';
        respondSlot = action => action === 'save'
            ? new Response('the snapshot does not fit this context', { status: 500 })
            : Response.json({});
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
        assert.ok(warnings.some(w => w.includes('(500)') && w.includes('the snapshot does not fit this context')), warnings.join('\n'));

        respondSlot = () => Response.json({});
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), ['generate', 'save A']);
    });

    it('generates and saves after a failed restore', async () => {
        const url = 'http://restore-error.test';
        respondSlot = action => action === 'restore' ? new Response('no such file', { status: 400 }) : Response.json({});
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('stops sending slot requests to a server whose restore answers 501, until its props cache is invalidated', async () => {
        const url = 'http://restore-501.test';
        respondSlot = action => action === 'restore' ? new Response('', { status: 501 }) : Response.json({});
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), ['restore A', 'generate']);
        assert.equal(warnings.filter(w => w.includes('--slot-save-path')).length, 1);

        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), ['generate']);

        respondSlot = () => Response.json({});
        LlamaCppProvider.invalidatePropsCache(url);
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('stops sending slot requests to a server whose save answers 501', async () => {
        const url = 'http://save-501.test';
        respondSlot = action => action === 'save' ? new Response('', { status: 501 }) : Response.json({});
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
        await generate(url, { name: 'A' });
        await generate(url, { name: 'A' });
        assert.deepEqual(takeCalls(), ['generate', 'generate']);
    });

    it('sends no slot requests with Persist Slot to Disk off, and treats an unset switch as on', async () => {
        const url = 'http://persist-off.test';
        await generate(url, { name: 'A', settings: { enableCacheSlot: false } });
        assert.deepEqual(takeCalls(), ['generate']);
        await generate(url, { name: 'A', settings: {} });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('abandons a pending restore when the caller aborts, and ends the generation with the abort', { timeout: 5_000 }, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const url = 'http://abort-restore.test';
        respondSlot = action => action === 'restore' ? new Promise(() => {}) : Response.json({});
        const ac = new AbortController();
        const pending = generate(url, { name: 'A', signal: ac.signal });
        await waitFor(() => calls.length === 1);
        ac.abort();
        await assert.rejects(pending, { name: 'AbortError' });
        assert.deepEqual(takeCalls(), ['restore A']);
    });

    it('abandons the restore at once for a signal that is already aborted', { timeout: 5_000 }, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const url = 'http://pre-aborted.test';
        respondSlot = action => action === 'restore' ? new Promise(() => {}) : Response.json({});
        await assert.rejects(generate(url, { name: 'A', signal: AbortSignal.abort() }), { name: 'AbortError' });
        assert.deepEqual(takeCalls(), []);
    });

    it('waits past 10 s for a slow restore and gives up at 120 s', { timeout: 5_000 }, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let release;
        respondSlot = action => action === 'restore'
            ? new Promise(resolve => { release = resolve; })
            : Response.json({});

        const slow = 'http://slow-restore.test';
        const pending = generate(slow, { name: 'A' });
        await waitFor(() => calls.includes('restore A'));
        t.mock.timers.tick(10_000);
        await flush();
        assert.deepEqual(calls, ['restore A']);
        release(Response.json({}));
        await pending;
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);

        respondSlot = action => action === 'restore' ? new Promise(() => {}) : Response.json({});
        const hung = 'http://hung-restore.test';
        const giveUp = generate(hung, { name: 'A' });
        await waitFor(() => calls.includes('restore A'));
        t.mock.timers.tick(119_999);
        await flush();
        assert.deepEqual(calls, ['restore A']);
        t.mock.timers.tick(1);
        await giveUp;
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
    });

    it('keeps one record per server', async () => {
        const first = 'http://first-server.test';
        const second = 'http://second-server.test';
        await generate(first, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
        await generate(second, { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
        await generate(first, { name: 'A' });
        assert.deepEqual(takeCalls(), ['generate', 'save A']);
    });

    it('shares one record across spellings of the same server', async () => {
        await generate('http://spelling.test:8080', { name: 'A' });
        assert.deepEqual(takeCalls(), RESTORE_GENERATE_SAVE);
        await generate('http://spelling.test:8080/', { name: 'A' });
        await generate('http://spelling.test:8080/v1', { name: 'A' });
        assert.deepEqual(takeCalls(), ['generate', 'save A', 'generate', 'save A']);
    });
});
