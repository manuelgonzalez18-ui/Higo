import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cents, money, unavailable, normalizeOffer, reasonFor } from '../src/club/rules.mjs';

const offer = {kind:'wash', vehicles:['moto'], car:'10', moto:'5,00', rate:'20', capacity:'2', starts:'2026-12-01', ends:'2026-12-31', remaining:1};
const driver = {eligible:true, vehicle:'moto', trips:4, paid:true};
const event = {...offer, kind:'event', min_trips:5};
test('USD prices are entered as exact cents', () => {
    assert.equal(cents('1,09'),109);
    assert.equal(cents('2.5'),250);
    assert.equal(money(500-100),'$4,00');
    for (const value of ['-2','1.055','2e2','','NaN','1000001']) assert.throws(() => cents(value));
});
test('draft defaults to paused and merchant-funded, even with a stale limit', () => {
    const o = normalizeOffer({...offer, limit:'100'});
    assert.equal(o.active,false);
    assert.equal(o.campaign_limit,0);
    assert.equal(o.moto,500);
    assert.equal(o.car,1000);
});
test('exceptional funding requires a nonzero limit', () => {
    const o = {...offer, funding:'higo'};
    assert.throws(() => normalizeOffer({...o,limit:'0'}));
    assert.equal(normalizeOffer({...o,limit:'0.99'}).campaign_limit,99);
});
test('sponsored tickets cannot be charged to Higo', () => {
    const o = normalizeOffer({...event, funding:'higo',limit:'50'});
    assert.equal(o.campaign_limit,0);
    assert.equal(o.car + o.moto,0);
    assert.equal(o.rate,100);
});
test('no vehicle or a backwards validity window fails', () => {
    assert.throws(() => normalizeOffer({...offer, vehicles:[]}));
    assert.throws(() => normalizeOffer({...offer, ends:'2026-11-02'}));
});
test('expired plan, other vehicle or no stock blocks creation', () => {
    assert.ok(unavailable(offer,{...driver,eligible:false},0));
    assert.ok(unavailable(offer,{...driver,vehicle:'van'},0));
    assert.ok(unavailable({...offer,remaining:0},driver,0));
});
test('the wash cooldown ends exactly at 30 days', () => {
    const o = {...offer,last:'2026-11-01T12:00:00Z'};
    assert.ok(unavailable(o,driver,Date.parse('2026-12-01T11:59:59Z')));
    assert.equal(unavailable(o,driver,Date.parse('2026-12-01T12:00:00Z')),'');
});
test('a paid plan and completed trips unlock one ticket', () => {
    assert.ok(unavailable(event,driver,0));
    assert.ok(unavailable(event,{...driver,trips:7,paid:false},0));
    assert.equal(unavailable(event,{...driver,trips:5},0),'');
    assert.ok(unavailable({...event,last:'2026-01-01'}, {...driver,trips:5},Date.parse('2026-12-31')));
});
test('already booked tickets stay accessible after expiry', () => {
    assert.equal(unavailable({...event,current:{id:'held'}},{...driver,eligible:false},0),'');
});
test('server diagnostics are not shown to drivers', () => {
    assert.doesNotMatch(reasonFor({message:'internal database details'}),/internal/);
});
test('admin route, permissions and scoped RPC are wired', () => {
    const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.match(read('src/App.jsx'),/path="\/admin\/club" element=\{<AdminGuard>/);
    assert.match(read('src/components/AdminGuard.jsx'),/\['\/admin\/club', \['manage_promos'\]\]/);
    assert.match(read('src/club/config.js'),/VITE_HIGO_CLUB_ENABLED === 'true'/);
    const client = read('src/club/ClubPage.jsx');
    assert.match(client,/rpc\('higo_club_rpc'/);
    assert.doesNotMatch(client,/localStorage|\.from\('/);
});
