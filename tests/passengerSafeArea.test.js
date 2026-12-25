// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const file = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const request = file('src/pages/RequestRidePage.jsx');
const confirm = file('src/pages/ConfirmTripPage.jsx');
const status = file('src/pages/RideStatusPage.jsx');
const css = file('src/styles/passengerSafeArea.css');

describe('Passenger safe-area regression', () => {
    it('uses shared native inset protection on request, confirmation and tracking', () => {
        for (const page of [request, confirm, status]) {
            expect(page).toContain('data-passenger-native={Capacitor.isNativePlatform()}');
            expect(page).toContain("import '../styles/passengerSafeArea.css'");
            expect(page).toContain('passenger-safe-layout');
        }
        expect(css).toContain('max(env(safe-area-inset-top, 0px), 44px)');
        expect(css).toContain('max(env(safe-area-inset-top, 0px), 28px)');
        expect(css).toContain('safe-area-inset-left');
        expect(css).toContain('safe-area-inset-right');
    });
    it('keeps all request actions accessible and reserves space for the header', () => {
        expect(request).toContain('passenger-request-header');
        expect(request).toContain('flex flex-col pointer-events-none');
        expect(request).toContain('passenger-request-bottom');
        expect(request).toContain('passenger-request-panel');
        expect(request).toContain('passenger-profile-button');
        expect(request).toContain('aria-label={currentUser ? "Mi Perfil" : "Iniciar Sesión"}');
        expect(request).toContain('title="Menú"');
        expect(request).toContain('title="Mis viajes"');
        expect(css).toContain('min-width: 44px');
        expect(css).toContain('overflow-y: auto');
        expect(css).toContain('height: 100dvh');
    });
    it('keeps drawer, confirmation and both tracking banners below the system bar', () => {
        expect(request).toContain('passenger-drawer-header');
        expect(confirm).toContain('passenger-confirm-header');
        expect(status).toContain('passenger-tracking-topbar');
        expect(status.match(/passenger-tracking-banner/g)).toHaveLength(2);
        expect(css).toContain('var(--passenger-tracking-gap) + var(--passenger-banner-gap)');
    });
});
