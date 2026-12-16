import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('operational KPIs are segmented by municipality, never investor cost accounting', async () => {
    const sql = await read('supabase/migrations/20261215194000_municipal_operational_analytics.sql');
    for (const metric of [
        'drivers_registered','drivers_online','drivers_with_membership',
        'driver_applications','applications_converted','rides_requested',
        'rides_accepted','rides_completed','rides_cancelled',
        'passengers_with_requests','deliveries_requested','deliveries_completed',
        'deliveries_cancelled','shop_orders','shop_orders_completed','stores_registered'
    ]) assert.match(sql, new RegExp("'"+metric+"'"), metric);
    assert.doesNotMatch(sql, /higo_municipal_finance_entries|capital_contribution|partner_return_paid/);
    assert.match(sql, /higo_assert_admin\('view_analytics'\)/);
    assert.match(sql, /'Sin asignar'/);
});

test('ride, order and store municipality attribution is a creation-time snapshot', async () => {
    const sql = await read('supabase/migrations/20261215194000_municipal_operational_analytics.sql');
    assert.match(sql, /before insert on public\.rides/);
    assert.match(sql, /before insert on public\.stores/);
    assert.match(sql, /before insert on public\.orders/);
    assert.match(sql, /higo_restrict_operational_territory_updates/);
    assert.match(sql, /before update of reporting_municipality_id on public\.rides/);
    assert.match(sql, /before update of reporting_municipality_id on public\.orders/);
    assert.doesNotMatch(sql, /update public\.rides\s+set reporting_municipality_id/);
    assert.doesNotMatch(sql, /update public\.orders\s+set reporting_municipality_id/);
});

test('uncertified operating coverage zones cannot be treated as municipal boundaries', async () => {
    const sql = await read('supabase/migrations/20261215194000_municipal_operational_analytics.sql');
    assert.match(sql, /reporting_verified boolean not null default false/);
    assert.match(sql, /z\.active and z\.reporting_verified/);
    assert.match(sql, /count\(\*\)=1/);
    assert.match(sql, /zone_boundary_verification_requires_audit/);
    assert.match(sql, /higo_clear_verified_zone_on_geometry_change/);
    assert.match(sql, /admin_verify_zone_municipality/);
    assert.match(sql, /admin_assign_store_reporting_municipality/);
    assert.match(sql, /admin_assign_application_reporting_municipality/);
});

test('municipal panel has operating and commercial views and no partner finance ledger', async () => {
    const page = await read('src/pages/AdminMunicipalRevenuePage.jsx');
    const nav = await read('src/components/AdminNav.jsx');
    assert.match(nav, /Analítica municipal/);
    assert.match(page, /admin_municipal_operational_kpis/);
    assert.match(page, /admin_municipal_membership_revenue/);
    assert.match(page, /Viajes solicitados/);
    assert.match(page, /Envíos completados/);
    assert.match(page, /Pedidos Higo Shop/);
    assert.match(page, /admin_verify_zone_municipality/);
    assert.match(page, /admin_assign_application_reporting_municipality/);
    assert.match(page, /admin_assign_store_reporting_municipality/);
    assert.doesNotMatch(page, /admin_municipal_finance_overview|capital_recovered_usd/);
});
