import test from 'node:test';
import assert from 'node:assert/strict';
import { headingDifference, maneuverIcon, navigationCue, navigationZoom, normalizeHeading, speedKmh, shouldRefreshRoutingOrigin } from '../src/utils/driverNavigationPreview.js';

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
