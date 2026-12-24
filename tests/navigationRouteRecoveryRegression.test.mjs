import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canRetainNavigationRoute, mergeNavigationRouteResult, navigationArrivalPrompt,
    navigationCueForFix, navigationDistanceToRoute, navigationRouteFailureCode,
    navigationRouteRetryDelay, navigationRouteView, previewVoicePrompt,
    shouldRequestNavigationRoute
} from '../src/utils/driverNavigationPreview.js';

const session = 'ride:2:10.482:-66.09';
const ready = {
    status: 'ready', routeSession: session, requestId: 1000, calculatedAt: 2000,
    routeAnchor: { lat: 10.48, lng: -66.09 },
    overviewPath: [{ lat: 10.48, lng: -66.09 }, { lat: 10.482, lng: -66.09 }],
    duration: { value: 120, text: '2 min' }, distance: { value: 200, text: '0.2 km' },
    steps: [{ maneuver: 'turn-right', instruction: 'Gira a la derecha',
        start_location: { lat: 10.4804, lng: -66.09 } }],
};
const fix = (now, lat = 10.4804, lng = -66.09, accuracyM = 8) => ({
    lat, lng, accuracyM, measuredAt: now, speedMps: 2,
});
const fail = (requestId = 4000, failedAt = 5000, failureCode = 'UNKNOWN_ERROR', routeSession = session) =>
    ({ status: 'unavailable', routeSession, requestId, failedAt, failureCode, steps: [] });

test('transient failure keeps the real route as an approximate reference, without old turns', () => {
    const raw = mergeNavigationRouteResult(ready, fail());
    const view = navigationRouteView(raw, fix(5000), 5000);
    assert.equal(raw.status, 'unavailable');
    assert.equal(raw.lastReadyRoute, ready);
    assert.equal(view.status, 'retrying');
    assert.equal(view.estimatedAt, 2000);
    assert.equal(view.overviewPath, ready.overviewPath);
    assert.equal(view.duration, ready.duration);
    assert.equal(view.distance, ready.distance);
    assert.deepEqual(view.steps, []);
    assert.equal(view.next_step, null);
    assert.equal(navigationCueForFix(view, fix(5000), 5000).instruction, 'Actualizando ruta…');
    assert.equal(previewVoicePrompt(view, fix(5000), 5000), null);
    // Old short remaining-distance estimates cannot trigger a wide-radius arrival.
    const near = { ...view, distance: { value: 5 } };
    assert.equal(navigationArrivalPrompt(near, fix(5000, 10.4816), { lat: 10.482, lng: -66.09 }, 2, 5000), null);
});

test('reference expires and is hidden with an off-route, stale, or inaccurate fix', () => {
    const raw = mergeNavigationRouteResult(ready, fail());
    for (const [position, now] of [
        [fix(5000, 10.4804, -66.089), 5000],
        [fix(5000), 21000],
        [fix(5000, 10.4804, -66.09, 36), 5000],
        [fix(62001), 62001],
        [{ ...fix(5000), accuracyM: undefined }, 5000],
    ]) {
        assert.equal(canRetainNavigationRoute(ready, position, now), false);
        const view = navigationRouteView(raw, position, now);
        assert.equal(view.status, 'unavailable');
        assert.equal(view.distance, undefined);
        assert.equal(view.overviewPath, undefined);
    }
    assert.ok(navigationDistanceToRoute(fix(5000), ready.overviewPath) < 0.1);
    assert.ok(navigationDistanceToRoute(fix(5000, 10.4804, -66.089), ready.overviewPath) > 90);
    assert.equal(navigationDistanceToRoute(fix(5000), []), Infinity);
});

test('repeat failures keep the original age, cannot cross ride/leg/destination, and success resets retry state', () => {
    const first = mergeNavigationRouteResult(ready, fail());
    const second = mergeNavigationRouteResult(first, fail(8000, 9000));
    assert.equal(second.lastReadyRoute, ready);
    assert.equal(second.failureCount, 2);
    assert.equal(navigationRouteView(second, fix(62001), 62001).status, 'unavailable');
    assert.equal(mergeNavigationRouteResult(second, fail(8000, 10000)), second);
    assert.equal(mergeNavigationRouteResult(second, fail(4000, 10000)), second);
    for (const other of ['other:2:10.482:-66.09', 'ride:1:10.482:-66.09', 'ride:2:10.49:-66.09']) {
        const initialFailure = mergeNavigationRouteResult(second, fail(10000, 11000, 'ZERO_RESULTS', other));
        assert.equal(initialFailure.lastReadyRoute, null);
        assert.equal(navigationRouteView(initialFailure, fix(11000), 11000).status, 'unavailable');
    }
    const success = { ...ready, requestId: 12000, calculatedAt: 12500 };
    assert.equal(mergeNavigationRouteResult(second, success), success);
    assert.equal(mergeNavigationRouteResult(success, fail(8000, 13000)), success);
    assert.equal(mergeNavigationRouteResult(success, fail(12000, 13000)), success);
    assert.equal(mergeNavigationRouteResult(success, fail(14000, 15000)).failureCount, 1);
});

test('initial failure never invents a route or ETA and is retried from latest GPS', () => {
    const result = mergeNavigationRouteResult(null, fail());
    const view = navigationRouteView(result, fix(5000), 5000);
    assert.equal(view.status, 'unavailable');
    assert.equal(view.duration, undefined);
    assert.equal(navigationCueForFix(view, fix(5000), 5000).instruction, 'Ruta no disponible. Reintentando…');
    const previous = { ...fix(4000), requestedAt: 4000 };
    assert.equal(shouldRequestNavigationRoute(previous, fix(7999), 7999, result), false);
    assert.equal(shouldRequestNavigationRoute(previous, fix(8000), 8000, result), true);
    assert.equal(shouldRequestNavigationRoute(previous, fix(5000), 21000, result), false);
});

test('retry backoff is progressive, bounded and respects quota / permanent errors', () => {
    assert.equal(navigationRouteRetryDelay({ failureCode: 'UNKNOWN_ERROR', failureCount: 1 }), 3000);
    assert.equal(navigationRouteRetryDelay({ failureCode: 'UNKNOWN_ERROR', failureCount: 2 }), 6000);
    assert.equal(navigationRouteRetryDelay({ failureCode: 'ZERO_RESULTS', failureCount: 1 }), 5000);
    assert.equal(navigationRouteRetryDelay({ failureCode: 'OVER_QUERY_LIMIT', failureCount: 1 }), 15000);
    assert.equal(navigationRouteRetryDelay({ failureCode: 'OVER_QUERY_LIMIT', failureCount: 9 }), 30000);
    assert.equal(navigationRouteRetryDelay({ failureCode: 'REQUEST_DENIED', failureCount: 1 }), 30000);
    assert.equal(navigationRouteFailureCode({ message: 'route failed: ZERO_RESULTS with coordinates' }), 'ZERO_RESULTS');
    assert.equal(navigationRouteFailureCode({ message: 'arbitrary request payload' }), 'UNKNOWN_ERROR');
});
