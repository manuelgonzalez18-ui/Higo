import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveNavigationVehicleKind, resolveVehicleMarkerRotation } from '../src/utils/vehicleMarkerRotation.js';
import { navigationMarkerHeading } from '../src/utils/driverNavigationPreview.js';
const source = readFileSync(new URL('../src/components/InteractiveMapGoogle.jsx', import.meta.url), 'utf8');

test('passenger map uses the same overhead vehicle artwork during search and after assignment', () => {
    const nearby = source.slice(source.indexOf('{/* Drivers */}'), source.indexOf('{/* Assigned Driver */}'));
    const assigned = source.slice(source.indexOf('{/* Assigned Driver */}'), source.indexOf('{/* Origin Marker */}'));
    for (const block of [nearby, assigned]) {
        assert.match(block, /<VehicleIconWithHeading/);
        assert.match(block, /passengerMarker=\{FEATURES\.driverNavigationPreview\}/);
        assert.match(block, /mapHeading=\{mapHeading\}/);
        assert.doesNotMatch(block, /navigationStyle[ =]/);
    }
    assert.match(source, /const useNewMarker = navigationStyle \|\| passengerMarker/);
    assert.match(source, /useNewMarker \? getNavigationVehicleMarker\(type\) : null/);
    assert.match(source, /navigationPreview: useNewMarker/);
    assert.match(source, /passengerMarker \? navigationMarkerHeading\(heading, mapHeading, null\) : heading/);
});

test('shared vehicle categories and passenger compass bearings stay aligned', () => {
    for (const [type, kind] of [['standard','carro'],['carro','carro'],['moto','moto'],['van','camioneta'],['camioneta','camioneta']]) {
        assert.equal(resolveNavigationVehicleKind(type), kind);
        const bearing = navigationMarkerHeading(90, 30, null);
        assert.equal(resolveVehicleMarkerRotation({ heading: bearing, type, navigationPreview: true }), 60);
    }
    assert.equal(navigationMarkerHeading(10, 350, null), 20);
    assert.equal(navigationMarkerHeading(90, 0, null), 90);
});

test('driver-only camera and own-vehicle navigation remain separate from passenger artwork', () => {
    assert.match(source, /navigationStyle && isDriver && \(\s*<DriverFollowCamera/);
    const self = source.slice(source.indexOf('{/* Driver Self Marker */}'), source.indexOf('{/* Intermediate stop markers */}'));
    assert.match(self, /heading=\{navigationMarkerHeading\(heading, mapHeading, projectedVehicleHeading\)\}/);
    assert.match(self, /type=\{vehicleType\} isLarge navigationStyle/);
    assert.doesNotMatch(self, /passengerMarker=/);
});
