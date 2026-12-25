// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DriverActiveRideRecovery from '../src/components/DriverActiveRideRecovery';
import PassengerActiveRideRecovery from '../src/components/PassengerActiveRideRecovery';
import { isClubRouteHash } from '../src/club/entry.mjs';

const fixtures = vi.hoisted(() => ({
    getSession: vi.fn(),
    profile: vi.fn(),
    ride: vi.fn(),
    from: vi.fn(),
    listeners: new Set(),
}));
vi.mock('@capacitor/app', () => ({
    App: { addListener: vi.fn(async () => ({ remove: vi.fn() })) },
}));
vi.mock('../src/services/supabase', () => ({
    supabase: {
        auth: {
            getSession: fixtures.getSession,
            onAuthStateChange: fn => {
                fixtures.listeners.add(fn);
                return { data: { subscription: { unsubscribe: () => fixtures.listeners.delete(fn) } } };
            },
        },
        from: fixtures.from,
    },
}));

let root, host;
function setHash(hash) {
    history.replaceState(null, '', '/' + hash);
}
async function emit(event = 'hashchange') {
    await act(async () => { window.dispatchEvent(new Event(event)); });
}
async function authEvent(event) {
    await act(async () => { for (const fn of fixtures.listeners) fn(event); });
}
async function mount(Component, hash) {
    setHash(hash);
    await act(async () => root.render(<Component/>));
}
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    fixtures.listeners.clear();
    fixtures.getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'fixture-user' } } } });
    fixtures.profile.mockReset().mockResolvedValue({ data: { role: 'driver' } });
    fixtures.ride.mockReset().mockResolvedValue({ data: { id: 'fixture-active-ride', status: 'accepted' }, error: null });
    fixtures.from.mockReset().mockImplementation(table => {
        const builder = {
            select: () => builder, eq: () => builder, in: () => builder,
            order: () => builder, limit: () => builder,
            maybeSingle: () => table === 'profiles' ? fixtures.profile() : fixtures.ride(),
        };
        return builder;
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    setHash('#/');
    vi.unstubAllGlobals();
});

describe('Club route boundary', () => {
    it('matches the driver and merchant portals, including query params and trailing slash', () => {
        for (const hash of ['#/club', '#/club?source=pay', '#/club/', '#/club/aliados']) {
            expect(isClubRouteHash(hash)).toBe(true);
        }
        for (const hash of ['', '#/', '#/driver', '#/clubhouse', '#/auth?club=beneficios']) {
            expect(isClubRouteHash(hash)).toBe(false);
        }
    });
});

describe.each([
    ['driver', DriverActiveRideRecovery, '#/driver'],
    ['passenger', PassengerActiveRideRecovery, '#/ride/fixture-active-ride'],
])('%s active ride recovery', (role, Component, destination) => {
    beforeEach(() => {
        fixtures.profile.mockResolvedValue({ data: { role } });
    });

    it('does not supersede Club login, even when a historical accepted ride exists', async () => {
        await mount(Component, '#/auth?club=beneficios');
        await authEvent('SIGNED_IN');
        setHash('#/club');
        await emit();
        await authEvent('TOKEN_REFRESHED');
        await emit('focus');
        expect(window.location.hash).toBe('#/club');
        expect(fixtures.getSession).not.toHaveBeenCalled();
        expect(fixtures.ride).not.toHaveBeenCalled();
    });

    it('preserves the allied merchant portal on initial session and focus', async () => {
        await mount(Component, '#/club/aliados');
        await authEvent('INITIAL_SESSION');
        await emit('focus');
        expect(window.location.hash).toBe('#/club/aliados');
        expect(fixtures.getSession).not.toHaveBeenCalled();
    });

    it('does not redirect if the pending ride result arrives after explicit Club navigation', async () => {
        let finish;
        fixtures.ride.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await mount(Component, '#/');
        expect(fixtures.ride).toHaveBeenCalledTimes(1);
        setHash('#/club');
        await emit();
        await act(async () => { finish({ data: { id: 'fixture-active-ride', status: 'accepted' }, error: null }); });
        expect(window.location.hash).toBe('#/club');
        // Suppression must not consume the active ride: leaving for the main app still restores it.
        setHash('#/');
        await emit();
        expect(window.location.hash).toBe(destination);
    });

    it('still recovers a real active ride from the normal home', async () => {
        await mount(Component, '#/');
        expect(fixtures.ride).toHaveBeenCalledTimes(1);
        expect(window.location.hash).toBe(destination);
    });

    it('does not redirect from normal home when no active ride exists', async () => {
        fixtures.ride.mockResolvedValue({ data: null, error: null });
        await mount(Component, '#/');
        expect(window.location.hash).toBe('#/');
    });
});
