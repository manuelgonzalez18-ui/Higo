import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/pages/RideStatusPage.jsx', import.meta.url), 'utf8');

test('passenger payment question asks for the method before paying', () => {
    assert.ok(source.includes('¿Cómo vas a pagar al conductor?'));
    assert.ok(!source.includes('¿Cómo pagaste al conductor?'));
    const payment = source.slice(source.indexOf('{/* Payment Confirmation (after trip is completed) */}'), source.indexOf('{/* Rating if Completed */}'));
    assert.ok(payment.includes('¿Cómo vas a pagar al conductor?'));
    assert.ok(payment.includes('Binance'));
    assert.ok(!payment.includes('Zelle'));
    assert.ok(!payment.includes("confirmPayment('zelle')"));
    for (const method of ['pago_movil', 'efectivo', 'binance']) {
        assert.ok(payment.includes("confirmPayment('" + method + "')"));
    }
});

test('Binance is stored under its own identifier and does not present the bank QR as a Binance payment', () => {
    const catalog = readFileSync(new URL('../src/data/paymentMethods.js', import.meta.url), 'utf8');
    const modal = readFileSync(new URL('../src/components/driver/PaymentReceiptModal.jsx', import.meta.url), 'utf8');
    assert.match(catalog, /BINANCE:\s*\{\s*id: 'binance',\s*label: 'Binance'/);
    assert.match(source, /payment_method: method/);
    assert.match(modal, /const isBinanceTripPayment = !manageOpen && !isDelivery && activeRide\?\.payment_method === 'binance'/);
    const conditional = modal.slice(modal.indexOf('{isBinanceTripPayment ? ('), modal.indexOf('{manageOpen && ('));
    const manual = conditional.slice(0, conditional.indexOf(') : ('));
    assert.match(manual, /Verifica que el pago haya llegado/);
    assert.doesNotMatch(manual, /<img|qrUrl/);
    assert.match(conditional, /\) : \([\s\S]*<img src=\{qrUrl\}/);
    assert.match(modal, /onClick=\{confirmDriverPayment\}/);
});
