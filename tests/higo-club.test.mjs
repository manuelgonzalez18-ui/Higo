import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clubEntry, clubLoginDestination, isClubBrowserPortal, clubAuthHash } from '../src/club/entry.mjs';
import { cents, money, unavailable, normalizeOffer, reasonFor } from '../src/club/rules.mjs';

const offer = {kind:'wash', vehicles:['moto'], car:'10', moto:'5,00', rate:'20', capacity:'2', starts:'2026-12-01', ends:'2026-12-31', remaining:1};
const driver = {eligible:true, vehicle:'moto', trips:4, paid:true};
const event = {...offer, kind:'event', min_trips:5};
test('club entry opens the catalog or the merchant route on the dedicated host', () => {
    const url = (path) => new URL(path, 'https://club.higoapp.com');
    assert.equal(clubEntry(url('/'),true,false),'/#/club');
    assert.equal(clubEntry(url('/aliados'),true,false),'/#/club/aliados');
    assert.equal(clubEntry(url('/aliados/?source=qr'),true,false),'/?source=qr#/club/aliados');
    assert.equal(clubEntry(url('/'),false,true),null);
});
test('opt-in preview does not redirect the passenger or driver sites', () => {
    const preview = new URL('https://sample.vercel.app/');
    assert.equal(clubEntry(preview,true,true),'/#/club');
    assert.equal(clubEntry(preview,true,false),null);
    for (const host of ['higoapp.com','higodriver.com','club.higoapp.com.example.org','vercel.app.example.org']) {
        assert.equal(clubEntry(new URL('https://'+host),true,true),null);
    }
});
test('deep links, auth callbacks and unknown paths survive a club visit', () => {
    for (const path of ['/#/admin/club','/#/auth?club=aliados','/#/reset-password','/#access_token=fixture','/cuenta-confirmada','/unmapped']) {
        assert.equal(clubEntry(new URL(path, 'https://club.higoapp.com'),true,true),null);
    }
});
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

test('receipt lookup is read-only and bound to authentication and venue assignments', () => {
    const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
    const sql=read('supabase/migrations/20261225051000_higo_club_receipts.sql');
    assert.match(sql,/actor uuid:=auth\.uid\(\)/);
    assert.match(sql,/op\.venue_id=p_venue and op\.user_id=actor/);
    assert.match(sql,/higo_assert_admin\('manage_promos',true\)/);
    assert.match(sql,/x\.redeemed_at is not null/);
    assert.match(sql,/revoke all on function public\.higo_club_receipts\(uuid,uuid\) from public,anon,authenticated/);
    assert.doesNotMatch(sql,/\b(update|insert into|delete from)\s+higo_club\.claims/i);
    assert.match(read('src/club/ClubPage.jsx'),/reference:claim\.id/);
    assert.match(reasonFor({message:'club_timeout'}),/no respondió a tiempo/);
});

test('insights and complaints remain private and do not mutate canjes or payments', () => {
    const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
    const sql=read('supabase/migrations/20261225052000_higo_club_insights.sql');
    assert.match(sql,/alter table higo_club\.cases enable row level security/);
    assert.match(sql,/claim_id uuid not null unique/);
    assert.match(sql,/on conflict\(claim_id\) do nothing/);
    assert.match(sql,/x\.id=ref and x\.driver_id=actor and x\.redeemed_at is not null/);
    assert.match(sql,/op\.user_id=actor and op\.venue_id=venue/);
    assert.match(sql,/higo_assert_admin\('manage_promos',true\)/);
    assert.match(sql,/row_case\.status is distinct from expected/);
    assert.match(sql,/public\.admin_audit_log/);
    assert.match(sql,/security invoker set search_path='' as \$\$\s*select higo_club\.insights/);
    assert.doesNotMatch(sql,/\b(update|insert into|delete from)\s+(higo_club\.claims|public\.driver_memberships)/i);
    assert.match(read('src/club/ClubPage.jsx'),/rpc\('higo_club_insights'/);
});

test('renewal comparison waits for a complete observation window and counts drivers once',()=>{
    const sql=readFileSync(new URL('../supabase/migrations/20261225052000_higo_club_insights.sql',import.meta.url),'utf8');
    assert.match(sql,/distinct on \(dm\.driver_id\)/);
    assert.match(sql,/dm\.expires_at<=p_at-interval '7 days'/);
    assert.match(sql,/x\.redeemed_at<b\.expires_at/);
    assert.match(sql,/n\.expires_at>b\.expires_at/);
    assert.match(sql,/n\.voided_at is null/);
});


test('club login destinations are fixed and disabled with the flag', () => {
    assert.equal(clubLoginDestination(true,'beneficios'),'/club');
    assert.equal(clubLoginDestination(true,'aliados'),'/club/aliados');
    for(const target of [null, 'driver', 'https://example.invalid', '/admin', '../admin']){
        assert.equal(clubLoginDestination(true,target),null);
    }
    assert.equal(clubLoginDestination(false,'beneficios'),null);
});
test('production web enables the club via a kill switch and checks the explicit backend',()=>{
    const workflow=readFileSync(new URL('../.github/workflows/deploy.yml',import.meta.url),'utf8');
    assert.match(workflow,/VITE_HIGO_CLUB_ENABLED: \$\{\{ vars\.VITE_HIGO_CLUB_ENABLED \|\| 'true'/);
    assert.match(workflow,/VITE_HIGO_CLUB_PREVIEW: 'false'/);
    assert.match(workflow,/https:\/\/yfgomicdcwifgeumqsvv\.supabase\.co/);
    assert.match(workflow,/Smoke test Higo Club production bundle/);
});

test('browser-only Club portal preserves its path and excludes the landing and spoofed domains', () => {
    const url = path => new URL(path, 'https://higodriver.com');
    assert.equal(clubEntry(url('/club/'), true, false), '/club/#/club');
    assert.equal(clubEntry(url('/club?source=qr'), true, false), '/club/?source=qr#/club');
    assert.equal(clubEntry(url('/club/#/auth?club=aliados'), true, false), null);
    assert.equal(clubEntry(url('/club/'), false, false), null);
    assert.equal(isClubBrowserPortal(url('/')), false);
    assert.equal(isClubBrowserPortal(url('/clubhouse/')), false);
    assert.equal(isClubBrowserPortal(new URL('https://www.higodriver.com/club/')), true);
    assert.equal(isClubBrowserPortal(new URL('https://higodriver.com.attacker.invalid/club/')), false);
    assert.equal(isClubBrowserPortal(new URL('https://higoapp.com/club/')), false);
    assert.equal(clubAuthHash('#/club/aliados?source=qr'), '#/auth?club=aliados');
    assert.equal(clubAuthHash('#/club'), '#/auth?club=beneficios');
});
test('dedicated Club bootstrap reuses session enforcement without loading mobility recovery or push', () => {
    const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.match(read('src/entry.jsx'),/isClubBrowserPortal\(window.location\)/);
    assert.match(read('src/club/ClubBrowserApp.jsx'),/useHigoSessionWatcher\(\{clubOnly:true\}\)/);
    const browser = read('src/club/clubBrowserEntry.jsx') + read('src/club/ClubBrowserApp.jsx');
    assert.doesNotMatch(browser,/import.*(?:DriverDashboard|ActiveRideRecovery|useGeolocation|pushNotifications|main\.jsx)/);
    assert.match(read('src/hooks/useHigoSessionWatcher.js'),/current_session_id/);
        assert.match(read('src/App.jsx'),/useHigoSessionWatcher\(\{onNativeResume:ensureFcmRegistration\}\)/);
});
