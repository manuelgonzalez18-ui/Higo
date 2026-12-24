import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/pages/RideStatusPage.jsx', import.meta.url), 'utf8');

test('passenger payment question asks for the method before paying', () => {
    assert.ok(source.includes('¿Cómo vas a pagar al conductor?'));
    assert.ok(!source.includes('¿Cómo pagaste al conductor?'));
    const payment = source.slice(source.indexOf('{/* Payment Confirmation (after trip is completed) */}'), source.indexOf('{/* Rating if Completed */}'));
    assert.ok(payment.includes('¿Cómo vas a pagar al conductor?'));
    for (const method of ['pago_movil', 'efectivo', 'zelle']) {
        assert.ok(payment.includes("confirmPayment('" + method + "')"));
    }
});
