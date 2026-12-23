import test from 'node:test';
import assert from 'node:assert/strict';
import { navigationEtaText, navigationMarkerHeading, projectedNavigationHeading, navigationHeadingPoint, createNavigationFollowTimeout, navigationViewportAnchor, navigationCameraCenter, resolveDriverNavigationMode, hasFreshNavigationFix, navigationCueForFix, previewVoicePrompt, headingDifference, maneuverIcon, navigationCue, navigationZoom, normalizeHeading, speedKmh, shouldRefreshRoutingOrigin, shouldRequestNavigationRoute, shouldRecoverNavigationFix, isNewNavigationFix, navigationArrivalPrompt, NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS } from '../src/utils/driverNavigationPreview.js';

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
    assert.equal(shouldRefreshRoutingOrigin(pos, pos, 10999, true), false);
    assert.equal(shouldRefreshRoutingOrigin(pos, pos, 11000, true), true);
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


test('follow resumes automatically and repeated gestures postpone the timeout; recenter cancels it', () => {
    let counter = 0; let resumed = 0;
    const timers = new Map();
    const timeout = createNavigationFollowTimeout(() => resumed++, {
        setTimer: (callback, delay) => { assert.equal(delay, 6000); const id = ++counter; timers.set(id, callback); return id; },
        clearTimer: id => timers.delete(id)
    });
    timeout.schedule();
    timeout.schedule();
    assert.equal(timers.size, 1);
    const [id, fire] = [...timers][0];
    timers.delete(id); fire();
    assert.equal(resumed, 1);
    timeout.schedule(); timeout.cancel();
    assert.equal(timers.size, 0);
});

test('camera anchor remains inside the visible gap as maneuver and sheet heights change', () => {
    const viewport = { width: 390, height: 860, top: 0 };
    for (const [top, bottom] of [[275, 650], [260, 580], [330, 490]]) {
        const anchor = navigationViewportAnchor(viewport, { bottom: top }, { top: bottom });
        assert.equal(anchor.x, 195);
        assert.ok(anchor.y >= top + 42 && anchor.y <= bottom - 42);
        assert.ok(anchor.y >= (top + bottom) / 2);
    }
    assert.deepEqual(navigationViewportAnchor(viewport, null, null, false), { x: 195, y: 430 });
    assert.equal(navigationViewportAnchor({ ...viewport, top: 30 }, { bottom: 305 }, { top: 680 }).y,
        navigationViewportAnchor(viewport, { bottom: 275 }, { top: 650 }).y);
});

test('camera correction moves the live vehicle toward the actual projected anchor', () => {
    const center = { lat: 10.48, lng: -66.09 }, position = { lat: 10.4801, lng: -66.0901 };
    const anchor = { x: 195, y: 480 };
    const args = { center, position, anchor, width: 390, height: 860, anchorGround: { lat: 10.4798, lng: -66.0902 } };
    const next = navigationCameraCenter({ ...args, projected: { x: 195, y: 430 } });
    assert.ok(Math.abs(next.lat - 10.4803) < 1e-8);
    assert.ok(Math.abs(next.lng - (-66.0899)) < 1e-8);
    assert.equal(navigationCameraCenter({ ...args, projected: { x: 197, y: 481 } }), null);
    assert.deepEqual(navigationCameraCenter({ ...args, projected: { x: 195, y: 1500 } }), position);
    assert.deepEqual(navigationCameraCenter({ ...args, projected: null }), position);
    assert.equal(navigationCameraCenter({ ...args, position: { lat: NaN, lng: -66 } }), null);
});


test('arrival and failed Directions statuses never render an ETA without duration', () => {
    // Reported Android failure: near-destination and unavailable responses
    // intentionally have no duration; the ETA bubble must not dereference it.
    for (const route of [null, {}, { status: 'near-destination', steps: [] },
        { status: 'unavailable', steps: [] }, { status: 'ready', steps: [] },
        { status: 'ready', duration: {} }, { status: 'ready', duration: { text: '' } },
        { status: 'unavailable', duration: { text: '5 min' } }]) {
        assert.equal(navigationEtaText(route), null);
    }
    assert.equal(navigationEtaText({ status: 'ready', duration: { text: '4 min' } }), '4 min');
    assert.equal(navigationEtaText({ duration: { text: '4 min' } }), '4 min');
});

test('north-facing vehicle assets align to the actual map rotation', () => {
    for (const bearing of [0, 90, 180, 270, 359]) {
        assert.equal(navigationMarkerHeading(bearing, bearing, null), 0);
        assert.equal(navigationMarkerHeading(bearing, 0, null), bearing);
    }
    assert.equal(navigationMarkerHeading(10, 350, null), 20);
    assert.equal(navigationMarkerHeading(350, 10, null), 340);
    assert.equal(navigationMarkerHeading(90, undefined, null), 90);
});

test('screen-projected marker follows the forward axis even with tilted map', () => {
    const center = { x: 120, y: 200 };
    assert.equal(projectedNavigationHeading(center, { x: 120, y: 170 }), 0);
    assert.equal(projectedNavigationHeading(center, { x: 150, y: 200 }), 90);
    assert.equal(projectedNavigationHeading(center, { x: 120, y: 230 }), 180);
    assert.equal(projectedNavigationHeading(center, { x: 90, y: 200 }), 270);
    const tilted = projectedNavigationHeading(center, { x: 140, y: 190 });
    assert.ok(Math.abs(tilted - 63.4349) < 0.001);
    assert.equal(navigationMarkerHeading(45, 0, tilted), tilted);
    assert.equal(projectedNavigationHeading(center, center), null);
    assert.equal(projectedNavigationHeading(null, center), null);
});

test('virtual heading point projects north east south and west without modifying actual GPS position', () => {
    const p = Object.freeze({ lat: 10.48, lng: -66.09 });
    const [north, east, south, west] = [0, 90, 180, 270].map(heading => navigationHeadingPoint(p, heading));
    assert.ok(north.lat > p.lat && Math.abs(north.lng - p.lng) < 1e-8);
    assert.ok(east.lng > p.lng);
    assert.ok(south.lat < p.lat && Math.abs(south.lng - p.lng) < 1e-8);
    assert.ok(west.lng < p.lng);
    assert.deepEqual(p, { lat: 10.48, lng: -66.09 });
    assert.equal(navigationHeadingPoint(p, NaN), null);
});

test('while driving, pending requests survive multiple GPS updates and retry when settled', () => {
    const previous = { lat: 10.48, lng: -66.09, requestedAt: 1000 };
    const moved = now => ({ lat: 10.482, lng: -66.09, measuredAt: now, accuracyM: 8 });
    assert.equal(shouldRequestNavigationRoute(null, moved(1000), 1000, null), true);
    for (const now of [5000, 9000, 12000, 15999]) {
        assert.equal(shouldRequestNavigationRoute(previous, moved(now), now, null), false);
        assert.equal(shouldRequestNavigationRoute(previous, moved(now), now, { requestId: 0, status: 'ready' }), false);
    }
    assert.equal(shouldRequestNavigationRoute(previous, moved(16000), 16000, null), true);
    assert.equal(shouldRequestNavigationRoute(previous, moved(6000), 6000, { requestId: 1000, status: 'ready' }), true);
    const stationary = now => ({...previous, measuredAt: now, accuracyM: 8});
    assert.equal(shouldRequestNavigationRoute(previous, stationary(10999), 10999, { requestId: 1000, status: 'unavailable' }), false);
    assert.equal(shouldRequestNavigationRoute(previous, stationary(11000), 11000, { requestId: 1000, status: 'unavailable' }), true);
    assert.equal(shouldRequestNavigationRoute(previous, moved(1000), 20000, null), false);
    assert.equal(NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS, 12000);
});

test('a valid route without a maneuver keeps useful guidance instead of calculating forever', () => {
    const fix = {lat: 10.48, lng: -66.09, measuredAt: 1000, accuracyM: 7};
    assert.equal(navigationCueForFix({status:'ready', steps:[]}, fix, 2000).instruction, 'Sigue la ruta marcada');
    assert.equal(navigationCueForFix({status:'unavailable', steps:[]}, fix, 2000).instruction, 'Ruta no disponible. Reintentando…');
});

test('GPS recovery uses a real newer sample and is rate limited', () => {
    const fix = {lat:10.48,lng:-66.09,measuredAt:1000,accuracyM:7};
    assert.equal(shouldRecoverNavigationFix(fix, 0, 8999), false);
    assert.equal(shouldRecoverNavigationFix(fix, 0, 9000), true);
    assert.equal(shouldRecoverNavigationFix(fix, 8999, 9000), false);
    assert.equal(isNewNavigationFix(fix, fix, 1000), false);
    assert.equal(isNewNavigationFix({...fix, measuredAt:9000}, fix, 9000), true);
    assert.equal(isNewNavigationFix({...fix, measuredAt:9000, accuracyM:100}, fix, 9000), false);
    assert.equal(isNewNavigationFix({...fix, measuredAt:null}, fix, 9000), false);
    assert.equal(isNewNavigationFix({...fix, measuredAt:null}, null, 9000), false);
});

test('arrival has priority near actual target with fresh, accurate GPS, even if routing is unavailable', () => {
    const target = {lat:10.48,lng:-66.09};
    const fix = {...target, measuredAt:1000, accuracyM:8, speedMps:1.5};
    const near = {...fix, lat:10.4801};
    const alternate = {...fix, lat:10.4803};
    assert.equal(navigationArrivalPrompt(null, near, target, 2, 2000).text, 'Has llegado a tu destino');
    assert.equal(navigationArrivalPrompt({status:'unavailable'}, near, target, 1, 2000).text, 'Has llegado al punto de recogida');
    assert.equal(navigationArrivalPrompt(null, near, target, 0, 2000), null);
    assert.equal(navigationArrivalPrompt(null, near, target, 2, 16001), null);
    assert.equal(navigationArrivalPrompt(null, {...near, accuracyM:60}, target, 2, 2000), null);
    assert.equal(navigationArrivalPrompt(null, {...near, accuracyM:null}, target, 2, 2000), null);
    assert.equal(navigationArrivalPrompt(null, {...near, speedMps:12}, target, 2, 2000), null);
    assert.equal(navigationArrivalPrompt(null, alternate, target, 2, 2000), null);
    const short = {status:'ready',distance:{value:30},calculatedAt:1000,routeAnchor:alternate};
    assert.equal(navigationArrivalPrompt(short, alternate, target, 2, 2000).key, 'arrival');
    assert.equal(navigationArrivalPrompt({...short,distance:{value:200}}, alternate, target, 2, 2000), null);
    assert.equal(navigationArrivalPrompt(short, {...fix,lat:10.481}, target, 2, 2000), null);
});
