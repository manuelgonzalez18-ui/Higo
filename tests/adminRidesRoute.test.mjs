import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('Viajes admin menu points to a real authenticated router page', async () => {
    const app = await read('src/App.jsx');
    const nav = await read('src/components/AdminNav.jsx');
    const guard = await read('src/components/AdminGuard.jsx');
    const ridesPage = await read('src/pages/AdminRidesPage.jsx');

    assert.match(nav, /to: '\/admin\/rides', label: 'Viajes'/);
    assert.match(app, /const AdminRidesPage\s*= lazy\(\(\) => import\('\.\/pages\/AdminRidesPage'\)\)/);
    assert.match(app, /<Route path="\/admin\/rides" element=\{<AdminGuard><AdminRidesPage \/><\/AdminGuard>\} \/>/);
    assert.match(guard, /\['\/admin\/rides', \['manage_operations'\]\]/);
    assert.match(ridesPage, /export default function AdminRidesPage\(\)/);
    assert.match(ridesPage, /listAdminRides/);
    assert.match(ridesPage, /getAdminRideMetrics/);
});
