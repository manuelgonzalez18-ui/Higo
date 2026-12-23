// Pure presentation helpers. They never change ride state, pricing or routing mode.
const iconByManeuver = {
    'turn-left': 'turn_left', 'turn-right': 'turn_right',
    'turn-slight-left': 'turn_slight_left', 'turn-slight-right': 'turn_slight_right',
    'turn-sharp-left': 'turn_left', 'turn-sharp-right': 'turn_right',
    'uturn-left': 'u_turn_left', 'uturn-right': 'u_turn_right',
    'roundabout-left': 'roundabout_left', 'roundabout-right': 'roundabout_right',
    'fork-left': 'fork_left', 'fork-right': 'fork_right',
    'ramp-left': 'turn_slight_left', 'ramp-right': 'turn_slight_right',
    'merge': 'merge', 'straight': 'straight',
};
export const maneuverIcon = (maneuver) => iconByManeuver[maneuver] || 'navigation';
export const normalizeHeading = (heading) => Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : 0;
export const headingDifference = (a, b) => Math.abs(((normalizeHeading(a) - normalizeHeading(b) + 540) % 360) - 180);
export function speedKmh(location, now = Date.now()) {
    const speed = location?.speedMps;
    const age = now - location?.measuredAt;
    if (!Number.isFinite(age) || age < 0 || age > 15000 || !Number.isFinite(speed) || speed < 0) return null;
    return Math.round(speed * 3.6);
}

export function navigationCue(routeInfo) {
    const [first, second] = routeInfo?.steps || [];
    // A route fetched from the current position starts with a travel segment.
    // When Google provides the next maneuver, its distance is the first segment's distance.
    if (first && (!first.maneuver || first.maneuver === 'straight') && second?.maneuver && second.instruction) {
        return { icon: maneuverIcon(second.maneuver), instruction: second.instruction, distance: first.distance?.text || null };
    }
    const step = first || routeInfo?.next_step;
    return {
        icon: step ? maneuverIcon(step.maneuver) : 'navigation',
        instruction: step?.instruction?.replace(/<[^>]*>/g, '') || 'Calculando ruta…',
        distance: step?.maneuver && step.maneuver !== 'straight' ? null : step?.distance?.text || null,
    };
}

export const navigationZoom = (routeInfo) => {
    const meters = routeInfo?.steps?.[0]?.distance?.value ?? routeInfo?.next_step?.distance?.value;
    return !Number.isFinite(meters) ? 17 : meters <= 150 ? 18 : meters <= 800 ? 17 : 16;
};

// Limit route refreshes in the experimental view while leaving the vehicle GPS live.
// This reduces duplicate requests; it is not a substitute for Navigation SDK map matching.
export function shouldRefreshRoutingOrigin(previous, position, now) {
    if (!Number.isFinite(position?.lat) || !Number.isFinite(position?.lng)) return false;
    if (!previous) return true;
    const age = now - previous.requestedAt;
    const dy = (position.lat - previous.lat) * 111320;
    const dx = (position.lng - previous.lng) * 111320 * Math.cos(position.lat * Math.PI / 180);
    const meters = Math.hypot(dx, dy);
    return (age >= 4000 && meters >= 12) || (age >= 20000 && meters >= 3);
}
