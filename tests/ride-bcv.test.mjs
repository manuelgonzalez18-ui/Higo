import test from 'node:test';
import assert from 'node:assert/strict';
import { rideBcv } from '../src/utils/rideBcv.mjs';

test('ride payment uses full BCV precision and displays two decimals', () => {
    assert.deepEqual(rideBcv('5.22', {rate: 100.1234, cached: true}), {total: '522,64', rate: '100,1234'});
    assert.equal(rideBcv(0, {rate: 100}).total, '0,00');
});
test('no conversion for stale or invalid quotes or missing fare', () => {
    for (const q of [null, {rate: 100, stale: true}, {rate: 0}, {rate: -1}, {rate: Infinity}, {rate: 'bad'}])
        assert.equal(rideBcv(5, q), null);
    assert.equal(rideBcv(null, {rate: 100}), null);
});

test('driver and passenger share the same BCV amount below USD', async () => {
    const { readFile } = await import('node:fs/promises');
    for (const path of ['components/driver/PaymentReceiptModal.jsx', 'pages/RideStatusPage.jsx']) {
        const source = await readFile(new URL('../src/' + path, import.meta.url), 'utf8');
        assert.match(source, /USD[\s\S]{0,160}<RideBcvAmount key=\{(?:activeRide|ride)\.id\} price=\{(?:activeRide|ride)\.price\}/);
    }
    assert.equal(rideBcv(13, {rate: 50}).total, '650,00');
});
