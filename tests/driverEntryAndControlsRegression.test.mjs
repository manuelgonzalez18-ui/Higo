import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { homeMode, readSessionProfile } from '../src/utils/sessionProfile.mjs';

const user = { id: 'account-id' };
const mockClient = ({ role = 'driver', sessionUser = user, authError = null, profileError = null, hangProfile = false } = {}) => {
    const calls = [];
    const client = {
        auth: {
            getSession: async () => ({ data: { session: sessionUser ? { user: sessionUser } : null }, error: authError }),
            getUser: async () => ({ data: { user: sessionUser }, error: authError }),
        },
        from(table) {
            calls.push(table);
            return {
                select(columns) { calls.push(columns); return this; },
                eq(column, id) { calls.push([column, id]); return this; },
                single() { return this; },
                abortSignal(signal) {
                    calls.push(signal);
                    if (hangProfile) return new Promise(() => {});
                    return Promise.resolve({ data: role ? { role } : null, error: profileError });
                },
            };
        },
    };
    return { client, calls };
};
test('restored driver session opens driver home directly using protected profile role', async () => {
    const { client, calls } = mockClient();
    const identity = await readSessionProfile(client);
    assert.equal(homeMode(identity), 'driver');
    assert.equal(homeMode(identity, true), 'driver');
    assert.deepEqual(calls.slice(0,3), ['profiles', 'role', ['id', user.id]]);
});
test('passengers, other roles and real signed-out guests do not become drivers', async () => {
    for (const role of ['passenger', 'admin', 'merchant']) {
        const { client } = mockClient({ role });
        const identity = await readSessionProfile(client);
        assert.equal(homeMode(identity), 'passenger');
        assert.equal(homeMode(identity, true), 'driver-landing');
    }
    const { client, calls } = mockClient({ sessionUser: null });
    const identity = await readSessionProfile(client);
    assert.equal(identity.user, null);
    assert.equal(homeMode(identity), 'passenger');
    assert.equal(homeMode(identity, true), 'driver-landing');
    assert.equal(calls.length, 0);
});
test('network and missing profile never silently choose passenger role or force sign-out', async () => {
    await assert.rejects(readSessionProfile(mockClient({ profileError: new Error('offline') }).client), /offline/);
    await assert.rejects(readSessionProfile(mockClient({ role: null }).client), /PROFILE_ROLE_UNAVAILABLE/);
    await assert.rejects(readSessionProfile(mockClient({ authError: new Error('auth offline') }).client), /auth offline/);
    const { client, calls } = mockClient({ hangProfile: true });
    await assert.rejects(readSessionProfile(client, { timeoutMs: 15 }), /READ_TIMEOUT/);
    assert.equal(calls[3].aborted, true);
});
test('direct driver dashboard still reads the verified user and checks the unique session', async () => {
    const { client, calls } = mockClient();
    const identity = await readSessionProfile(client, { verified: true, fields: '*' });
    assert.equal(identity.profile.role, 'driver');
    assert.equal(calls[1], '*');
    const src = await readFile(new URL('../src/pages/DriverDashboard.jsx', import.meta.url), 'utf8');
    assert.match(src, /readSessionProfile\(supabase, \{ verified: true, fields: '\*' \}\)/);
    assert.match(src, /userProfile.role !== 'driver'/);
    assert.match(src, /localSessionId !== userProfile.current_session_id/);
    assert.match(src, /if \(activeRide\) \{\s*toast.warning\("Completa el viaje actual antes de salir/);
});
test('root route waits for role, replaces direct driver home and leaves explicit routes intact', async () => {
    const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
    assert.match(app, /<Route path="\/" element=\{<RootHome \/>\}/);
    assert.match(app, /mode === 'driver'\) return <Navigate to="\/driver" replace/);
    assert.match(app, /<Route path="\/ride\/:id"/);
    assert.match(app, /<Route path="\/higo-pay"/);
    assert.match(app, /location.pathname === '\/' && !homeUserId/);
    const auth = await readFile(new URL('../src/pages/AuthPage.jsx', import.meta.url), 'utf8');
    assert.match(auth, /let role = null;/);
    assert.doesNotMatch(auth, /let role = 'passenger';/);
});
test('driver QR, Higo Pay, stats and logout share the safe-area responsive toolbar', async () => {
    const driver = await readFile(new URL('../src/pages/DriverDashboard.jsx', import.meta.url), 'utf8');
    const modal = await readFile(new URL('../src/components/driver/PaymentReceiptModal.jsx', import.meta.url), 'utf8');
    const css = await readFile(new URL('../src/index.css', import.meta.url), 'utf8');
    assert.match(driver, /driver-control-header flex flex-wrap/);
    assert.match(driver, /data-driver-toolbar[\s\S]*ref=\{setQrControlContainer\}[\s\S]*navigate\('\/higo-pay'\)[\s\S]*navigate\('\/driver\/stats'\)[\s\S]*onClick=\{handleLogout\}/);
    assert.match(driver, /controlContainer=\{qrControlContainer\}/);
    assert.match(modal, /return createPortal\([\s\S]*<button[\s\S]*Cargar QR de cobro[\s\S]*controlContainer/);
    assert.doesNotMatch(modal, /right-\[10rem\]/);
    assert.match(css, /max\(env\(safe-area-inset-top, 0px\), 44px\)/);
    assert.match(css, /safe-area-inset-left/);
    assert.match(css, /safe-area-inset-right/);
});
