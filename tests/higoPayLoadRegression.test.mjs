import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readWithDeadline, unwrapRead, loadReadSections } from '../src/utils/readWithDeadline.mjs';
import { createBcvRateClient } from '../src/services/bcv.js';
import { rideBcv } from '../src/utils/rideBcv.mjs';

const never = () => new Promise(() => {});
const response = (rate = 100.1234, stale = false) => ({
    ok: true, json: async () => ({ ok: true, rate, source: 'BCV', fetchedAt: '2026-12-24', stale }),
});
const memoryStorage = () => {
    const values = new Map();
    return { getItem: key => values.get(key) ?? null, setItem: (key,value) => values.set(key,value) };
};

test('read deadline settles and aborts even when mobile fetch ignores cancellation', async () => {
    let signal;
    await assert.rejects(readWithDeadline(s => { signal = s; return never(); }, 15), /READ_TIMEOUT/);
    assert.equal(signal.aborted, true);
    assert.equal(await readWithDeadline(() => Promise.resolve('ok'), 100), 'ok');
});

test('Higo Pay publishes fast plans and available data before slow optional sections', async () => {
    const seen = [];
    await loadReadSections({
        plans: async () => [{ id: 'monthly', amount: 25 }],
        rate: never,
        rides: async () => [],
        reports: () => Promise.reject(new Error('offline')),
    }, (name, result) => seen.push([name, result]), { plans: 100, rate: 20, rides: 100, reports: 100 });
    assert.equal(seen.find(([key]) => key === 'plans')[1].status, 'ready');
    assert.ok(seen.findIndex(([key]) => key === 'plans') < seen.findIndex(([key]) => key === 'rate'));
    assert.deepEqual(seen.find(([key]) => key === 'rides')[1], { status: 'ready', data: [] });
    assert.deepEqual(seen.find(([key]) => key === 'rate')[1], { status: 'error' });
    assert.deepEqual(seen.find(([key]) => key === 'reports')[1], { status: 'error' });
    assert.throws(() => unwrapRead({ data: null, error: new Error('invalid query') }), /invalid query/);
});

test('BCV shared in-flight read times out for every consumer and releases slot for a successful retry', async () => {
    let calls = 0;
    let pendingSignal;
    const storage = memoryStorage();
    const getRate = createBcvRateClient({
        storage: () => storage, timeoutMs: 20,
        fetcher: (_url, config) => {
            calls++;
            if (calls === 1) { pendingSignal = config.signal; return never(); }
            return Promise.resolve(response());
        },
    });
    const driver = getRate();
    const pay = getRate();
    assert.equal(driver, pay);
    assert.deepEqual(await Promise.all([driver,pay]), [null,null]);
    assert.equal(pendingSignal.aborted, true);
    assert.equal(calls, 1);
    const valid = await getRate();
    assert.equal(valid.rate, 100.1234);
    assert.equal(rideBcv(1.91, valid).total, '191,24');
    assert.equal(calls, 2);
    assert.equal((await getRate()).rate, 100.1234);
    assert.equal(calls, 2);
});

test('BCV response body also has a deadline and fallback is stale, never a current fare conversion', async () => {
    const storage = memoryStorage();
    let time = 1000;
    let calls = 0;
    const getRate = createBcvRateClient({
        storage: () => storage, now: () => time, dedupeMs: 0, timeoutMs: 20,
        fetcher: () => {
            calls++;
            if (calls === 1) return Promise.resolve(response(100));
            if (calls === 2) return Promise.resolve({ ok: true, json: never });
            return Promise.resolve(response(101));
        },
    });
    assert.equal((await getRate()).rate, 100);
    time += 1000;
    const stale = await getRate();
    assert.equal(stale.stale, true);
    assert.equal(stale.rate, 100);
    assert.equal(rideBcv(2, stale), null);
    assert.equal((await getRate()).rate, 101);
});

test('invalid or stale upstream rate cannot be used as fresh and does not poison later retry', async () => {
    let calls = 0;
    const getRate = createBcvRateClient({
        storage: () => memoryStorage(), timeoutMs: 100,
        fetcher: () => Promise.resolve(calls++ === 0 ? response('invalid') : calls === 2 ? response(100, true) : response(101)),
    });
    assert.equal(await getRate(), null);
    const stale = await getRate();
    assert.equal(stale.stale, true);
    assert.equal(rideBcv(2, stale), null);
    assert.equal((await getRate()).rate, 101);
});

test('Higo Pay requires authorized profile and renders before optional read sections settle', async () => {
    const src = await readFile(new URL('../src/pages/HigoPayPage.jsx', import.meta.url), 'utf8');
    assert.match(src, /readWithDeadline\(\(\) => supabase.auth.getUser\(\)\)/);
    assert.match(src, /currentProfile.role !== 'driver'/);
    assert.match(src, /setProfile\(currentProfile\);\s*setLoading\(false\);[\s\S]*await loadReadSections\(/);
    assert.match(src, /quote.stale/);
    assert.match(src, /sectionStatus.plans !== 'ready'/);
    assert.match(src, /Tasa BCV no disponible/);
    assert.match(src, /Historial no disponible temporalmente/);
    assert.match(src, /onClick=\{retryLoad\}/);
});
