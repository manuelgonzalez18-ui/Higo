import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveDriverNavigationMode, hasFreshNavigationFix, navigationCueForFix, previewVoicePrompt, headingDifference, maneuverIcon, navigationCue, navigationZoom, normalizeHeading, speedKmh, shouldRefreshRoutingOrigin } from '../src/utils/driverNavigationPreview.js';

test('heading follows shortest rotation over north', () => {
    assert.equal(normalizeHeading(-10), 350);
    assert.equal(normalizeHeading(360), 0);
    assert.equal(headingDifference(359, 1), 2);
    assert.equal(headingDifference(1, 359), 2);
});
test('GPS speed distinguishes stopped, missing, negative and stale samples', () => {
    assert.equal(speedKmh({ speedMps: 10, measuredAt: 1000 }, 2000), 36);
    assert.equal(speedKmh({ speedMps: 0, measuredAt: 1000 }, 2000), 0);
    assert.equal(speedKmh({ speedMps: null, measuredAt: 1000 }, 2000), null);
    assert.equal(speedKmh({ speedMps: -1, measuredAt: 1000 }, 2000), null);
    assert.equal(speedKmh({ speedMps: 10, measuredAt: 1000 }, 16001), null);
});
test('roundabout uses actual instruction and preceding segment distance', () => {
    const route = { steps: [
        { instruction: 'Sigue recto', distance: { text: '850 m', value: 850 } },
        { instruction: 'En la rotonda, toma la segunda salida', maneuver: 'roundabout-right', distance: { text: '2 km', value: 2000 } },
    ] };
    assert.deepEqual(navigationCue(route), {
        instruction: 'En la rotonda, toma la segunda salida', icon: 'roundabout_right', distance: '850 m',
    });
    assert.equal(navigationZoom(route), 16);
});
test('do not describe the distance after an immediate turn as distance to turn', () => {
    const route = { steps: [{ maneuver: 'turn-left', instruction: 'Gira a la izquierda', distance: { text: '850 m' } }] };
    assert.deepEqual(navigationCue(route), { icon: 'turn_left', instruction: 'Gira a la izquierda', distance: null });
});
test('safe fallback when route or maneuver is unknown', () => {
    assert.equal(navigationCue(null).instruction, 'Calculando ruta…');
    assert.equal(maneuverIcon('unknown'), 'navigation');
    assert.equal(navigationZoom(null), 17);
    assert.equal(navigationZoom({ steps: [{ distance: { value: 80 } }] }), 18);
});
test('route refresh is movement and time bounded', () => {
    const anchor = { lat: 10.48, lng: -66.09, requestedAt: 1000 };
    assert.equal(shouldRefreshRoutingOrigin(null, anchor, 1000), true);
    assert.equal(shouldRefreshRoutingOrigin(anchor, anchor, 60000), false);
    const moved = { lat: 10.4802, lng: -66.09 };
    assert.equal(shouldRefreshRoutingOrigin(anchor, moved, 2000), false);
    assert.equal(shouldRefreshRoutingOrigin(anchor, moved, 5000), true);
    assert.equal(shouldRefreshRoutingOrigin(anchor, { lat: NaN }, 5000), false);
});

test('preview suppresses maneuvers on missing, stale or inaccurate GPS', () => {
    const fix = { lat: 10.48, lng: -66.09, measuredAt: 1000, accuracyM: 12 };
    const route = { steps: [{ instruction: 'Gira a la derecha', maneuver: 'turn-right' }] };
    assert.equal(hasFreshNavigationFix(fix, 2000), true);
    assert.equal(hasFreshNavigationFix({ ...fix, accuracyM: 100 }, 2000), false);
    assert.equal(hasFreshNavigationFix({ ...fix, lat: NaN }, 2000), false);
    assert.equal(hasFreshNavigationFix(fix, 999), false);
    assert.equal(navigationCueForFix(route, fix, 2000).instruction, 'Gira a la derecha');
    assert.equal(navigationCueForFix(route, fix, 16001).instruction, 'Esperando señal GPS');
    assert.equal(navigationCueForFix(route, null, 2000).icon, 'gps_off');
    assert.equal(navigationCueForFix({ status: 'unavailable' }, fix, 2000).icon, 'sync_problem');
    assert.equal(navigationCueForFix({ status: 'near-destination' }, fix, 2000).icon, 'location_on');
    const oldRoute = { ...route, status: 'ready', calculatedAt: 1000, routeAnchor: { lat: 10.48, lng: -66.09 } };
    assert.equal(navigationCueForFix(oldRoute, { ...fix, lat: 10.481, measuredAt: 22000 }, 22000).icon, 'sync');
    assert.equal(navigationCueForFix(oldRoute, { ...fix, measuredAt: 22000 }, 22000).instruction, 'Gira a la derecha');
});
test('preview voice prompts use the upcoming maneuver and stable key across route refreshes', () => {
    const location = { lat: 10.48, lng: -66.09, measuredAt: 1000, accuracyM: 5 };
    const turn = { maneuver: 'turn-right', instruction: 'Gira a la derecha', start_location: { lat: 10.482, lng: -66.09 } };
    const route = meters => ({ status: 'ready', calculatedAt: 1000, steps: [
        { instruction: 'Sigue recto', distance: { value: meters } }, turn,
    ] });
    assert.equal(previewVoicePrompt(route(900), location, 2000), null);
    const advance = previewVoicePrompt(route(250), location, 2000);
    assert.equal(advance.text, 'En 250 metros, Gira a la derecha');
    assert.equal(previewVoicePrompt(route(220), location, 2000).key, advance.key);
    const imminent = previewVoicePrompt(route(40), location, 2000);
    assert.notEqual(imminent.key, advance.key);
    assert.equal(imminent.text, 'Gira a la derecha');
    assert.equal(previewVoicePrompt({ status: 'unavailable' }, location, 2000), null);
    assert.equal(previewVoicePrompt(route(40), location, 17000), null);
    assert.equal(previewVoicePrompt(route(40), { ...location, measuredAt: 22000 }, 22000), null);
});
test('failed routing retries at a bounded interval even without movement', () => {
    const pos = { lat: 10.48, lng: -66.09, requestedAt: 1000 };
    assert.equal(shouldRefreshRoutingOrigin(pos, pos, 20999, true), false);
    assert.equal(shouldRefreshRoutingOrigin(pos, pos, 21000, true), true);
    assert.equal(shouldRefreshRoutingOrigin(pos, pos, 21000, false), false);
});

test('the new map and vehicle persist online before, during and after a passenger ride', () => {
    const flags = { enabled: true, supportsPreview: true };
    const ride = { id: 'test-ride', service_type: 'standard' };
    const states = [
        { activeRide: null, navStep: 0, guidance: false },
        { activeRide: ride, navStep: 1, guidance: true },
        { activeRide: ride, navStep: 2, guidance: true },
        { activeRide: ride, navStep: 0, guidance: false },
        { activeRide: null, navStep: 0, guidance: false },
        // A stale step without a ride must not activate voice or route guidance.
        { activeRide: null, navStep: 1, guidance: false },
    ];
    for (const { activeRide, navStep, guidance } of states) {
        assert.deepEqual(resolveDriverNavigationMode({ ...flags, activeRide, navStep }), {
            navigationStyle: true, navigationPreview: guidance,
        });
    }
});

test('delivery, unsupported map engines and disabled flag retain their existing appearance', () => {
    const flags = { enabled: true, supportsPreview: true };
    const legacy = { navigationStyle: false, navigationPreview: false };
    for (const navStep of [0, 1, 2]) {
        for (const activeRide of [{ service_type: 'delivery' }, { service_type: 'standard', delivery_info: {} }]) {
            assert.deepEqual(resolveDriverNavigationMode({ ...flags, activeRide, navStep }), legacy);
        }
        for (const activeRide of [null, { service_type: 'standard' }]) {
            assert.deepEqual(resolveDriverNavigationMode({ ...flags, enabled: false, activeRide, navStep }), legacy);
            assert.deepEqual(resolveDriverNavigationMode({ ...flags, supportsPreview: false, activeRide, navStep }), legacy);
        }
    }
});
