import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('membership territory is snapshotted for newly created payments, not assigned retrospectively', async () => {
    const sql = await read('supabase/migrations/20261215190000_municipal_membership_revenue.sql');
    assert.match(sql, /add column if not exists municipality_id bigint/);
    assert.match(sql, /before insert on public\.driver_memberships/);
    assert.match(sql, /new\.municipality_id := \(/);
    assert.match(sql, /higo_reject_membership_territory_change/);
    assert.match(sql, /before update of municipality_id on public\.driver_memberships/);
    assert.doesNotMatch(sql, /update public\.driver_memberships\s+set municipality_id/i);
});

test('territorial reporting distinguishes bank validation from admin reports and legacy currency anomalies', async () => {
    const sql = await read('supabase/migrations/20261215190000_municipal_membership_revenue.sql');
    assert.match(sql, /m\.plan_id is null or m\.currency is distinct from 'USD'/);
    assert.match(sql, /pr\.membership_id=m\.id/);
    assert.match(sql, /pr\.id::text=m\.payment_report_id/);
    assert.match(sql, /pr\.status='validated'/);
    assert.match(sql, /'verified_banesco'/);
    assert.match(sql, /'admin_unreconciled'/);
    assert.match(sql, /'needs_review'/);
    assert.match(sql, /'courtesy'/);
    assert.match(sql, /'Sin asignar'/);
    assert.match(sql, /higo_assert_admin\('view_analytics'\)/);
    assert.match(sql, /higo_assert_admin\('manage_memberships', true\)/);
});

test('admin UI provides municipal revenue breakdown and assignment controls', async () => {
    const app = await read('src/App.jsx');
    const nav = await read('src/components/AdminNav.jsx');
    const page = await read('src/pages/AdminMunicipalRevenuePage.jsx');
    assert.match(app, /path="\/admin\/municipal-revenue"/);
    assert.match(nav, /Ingresos por municipio/);
    assert.match(page, /admin_municipal_membership_revenue/);
    assert.match(page, /admin_assign_driver_municipality/);
    assert.match(page, /admin_create_higo_municipality/);
    assert.match(page, /Exportar CSV/);
    assert.match(page, /nuevas membresías/);
});
