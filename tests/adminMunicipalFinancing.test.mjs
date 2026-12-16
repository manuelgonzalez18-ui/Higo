import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('ledger has municipality-scoped projects and no assumed funding commitment or return multiple', async () => {
    const sql = await read('supabase/migrations/20261215193000_municipal_financing_ledger.sql');
    assert.match(sql, /references public\.higo_municipalities\(id\)/);
    assert.match(sql, /'capital_contribution'/);
    assert.match(sql, /'launch_expense'/);
    assert.match(sql, /'operating_expense'/);
    assert.match(sql, /'tax_payment'/);
    assert.match(sql, /'capital_recovered'/);
    assert.match(sql, /'partner_return_paid'/);
    assert.doesNotMatch(sql, /default (30000|1\.2|0\.2|20\.0)/);
    assert.doesNotMatch(sql, /update public\.driver_memberships/i);
});

test('ledger has multi-currency accounting with evidence and no direct table permissions', async () => {
    const sql = await read('supabase/migrations/20261215193000_municipal_financing_ledger.sql');
    assert.match(sql, /currency in \('USD','VES'\)/);
    assert.match(sql, /amount_usd numeric\(18,2\) generated always as/);
    assert.match(sql, /fx_rate_date date/);
    assert.match(sql, /document_reference text not null/);
    assert.match(sql, /status text not null default 'pending'/);
    assert.match(sql, /revoke all on public\.higo_municipal_finance_entries from public, anon, authenticated/);
    assert.match(sql, /higo_assert_admin\('view_analytics'\)/);
    assert.match(sql, /higo_assert_admin\('manage_memberships',true\)/);
    assert.match(sql, /financial_self_approval_forbidden/);
    assert.match(sql, /capital_recovery_exceeds_documented_contributions/);
    assert.match(sql, /signed_contract_reference_required_for_partner_payments/);
    assert.match(sql, /admin_attach_municipal_financing_contract/);
});

test('admin UI separates municipal income from investment cost and recovery tracking', async () => {
    const app = await read('src/App.jsx');
    const nav = await read('src/components/AdminNav.jsx');
    const page = await read('src/pages/AdminMunicipalFinancingPage.jsx');
    assert.match(app, /path="\/admin\/municipal-financing"/);
    assert.match(nav, /Inversión territorial/);
    assert.match(page, /admin_municipal_finance_overview/);
    assert.match(page, /admin_register_municipal_finance_entry/);
    assert.match(page, /admin_review_municipal_finance_entry/);
    assert.match(page, /admin_attach_municipal_financing_contract/);
    assert.match(page, /Exportar CSV/);
    assert.match(page, /capital_usd/);
    assert.match(page, /principal_pending_usd/);
    assert.match(page, /No calcula utilidad fiscal, dividendos ni obligaciones/);
});
