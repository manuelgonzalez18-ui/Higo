// Pure presentation helpers. They never change ride state, pricing or routing mode.

// Keep the driver's approved visual style between passenger trips. Guidance
// is a separate concern and must never start on the online waiting screen.
export function resolveDriverNavigationMode({ enabled, supportsPreview, activeRide, navStep }) {
    const passengerRide = !!activeRide && activeRide.service_type !== 'delivery' && !activeRide.delivery_info;
    const navigationStyle = !!(enabled && supportsPreview && (!activeRide || passengerRide));
    const navigationPreview = navigationStyle && passengerRide && (navStep === 1 || navStep === 2);
    return { navigationStyle, navigationPreview };
}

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

// Directions can intentionally return a status without a duration (e.g.
// near the destination, no route, or retry). Never dereference a missing ETA.
export function navigationEtaText(routeInfo) {
    if (!routeInfo || (routeInfo.status && routeInfo.status !== 'ready')) return null;
    const text = routeInfo.duration?.text;
    return typeof text === 'string' && text.trim() ? text.trim() : null;
}

// The top of all three original vehicle assets is north at zero rotation.
// Use the projected direction when available (even on a tilted/rotated map),
// otherwise subtract the actual map rotation from the GPS bearing.
export function navigationMarkerHeading(vehicleHeading, mapHeading, screenHeading) {
    if (Number.isFinite(screenHeading)) return normalizeHeading(screenHeading);
    return normalizeHeading(normalizeHeading(vehicleHeading) - normalizeHeading(mapHeading));
}

export function projectedNavigationHeading(from, to) {
    if (![from?.x, from?.y, to?.x, to?.y].every(Number.isFinite)) return null;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (Math.hypot(dx, dy) < 0.5) return null;
    return normalizeHeading(Math.atan2(dx, -dy) * 180 / Math.PI);
}
export function hasFreshNavigationFix(location, now = Date.now()) {
    const age = now - location?.measuredAt;
    return Number.isFinite(location?.lat) && Math.abs(location.lat) <= 90
        && Number.isFinite(location?.lng) && Math.abs(location.lng) <= 180
        && (!Number.isFinite(location.accuracyM) || (location.accuracyM >= 0 && location.accuracyM <= 80))
        && Number.isFinite(location.measuredAt) && location.measuredAt > 0
        && Number.isFinite(age) && age >= 0 && age <= 15000;
}

export function navigationCueForFix(routeInfo, location, now = Date.now()) {
    if (!hasFreshNavigationFix(location, now)) {
        return { icon: 'gps_off', instruction: 'Esperando señal GPS', distance: null };
    }
    if (routeInfo?.status === 'retrying') {
        return { icon: 'sync', instruction: 'Actualizando ruta…', distance: null };
    }
    if (routeInfo?.status === 'unavailable') {
        return { icon: 'sync_problem', instruction: 'Ruta no disponible. Reintentando…', distance: null };
    }
    if (routeInfo?.status === 'near-destination') {
        return { icon: 'location_on', instruction: 'Cerca del punto de llegada', distance: null };
    }
    if (routeInfo?.status === 'ready' && Number.isFinite(routeInfo.calculatedAt)
        && now - routeInfo.calculatedAt > 20000 && routeInfo.routeAnchor) {
        const dlat = (location.lat - routeInfo.routeAnchor.lat) * 111320;
        const dlng = (location.lng - routeInfo.routeAnchor.lng) * 111320 * Math.cos(location.lat * Math.PI / 180);
        if (Math.hypot(dlat, dlng) > 60) {
            return { icon: 'sync', instruction: 'Actualizando ruta…', distance: null };
        }
    }
    return navigationCue(routeInfo);
}

// Route responses are anchored at the current GPS position. Dedupe by the
// actual maneuver location instead of step index; refreshes change step indices.
export function previewVoicePrompt(routeInfo, location, now = Date.now()) {
    if (!hasFreshNavigationFix(location, now) || routeInfo?.status !== 'ready'
        || !Number.isFinite(routeInfo.calculatedAt) || now - routeInfo.calculatedAt < 0
        || now - routeInfo.calculatedAt > 20000) return null;
    const [first, second] = routeInfo.steps || [];
    if (!first) return null;
    const immediate = first.maneuver && first.maneuver !== 'straight';
    const turn = immediate ? first : second;
    const meters = immediate ? 0 : first.distance?.value;
    if (!turn?.instruction || !turn.maneuver || turn.maneuver === 'straight'
        || !Number.isFinite(meters) || meters < 0 || meters > 300
        || !Number.isFinite(turn.start_location?.lat) || !Number.isFinite(turn.start_location?.lng)) return null;
    const key = `${turn.maneuver}|${turn.start_location.lat.toFixed(4)},${turn.start_location.lng.toFixed(4)}`;
    const phase = meters <= 50 ? 'now' : 'advance';
    return { key: `${key}|${phase}`, text: phase === 'now' ? turn.instruction
        : `En ${Math.round(meters / 10) * 10} metros, ${turn.instruction}` };
}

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
        instruction: step?.instruction?.replace(/<[^>]*>/g, '') || (routeInfo?.status === 'ready' ? 'Sigue la ruta marcada' : 'Calculando ruta…'),
        distance: step?.maneuver && step.maneuver !== 'straight' ? null : step?.distance?.text || null,
    };
}

export const navigationZoom = (routeInfo) => {
    const meters = routeInfo?.steps?.[0]?.distance?.value ?? routeInfo?.next_step?.distance?.value;
    return !Number.isFinite(meters) ? 17 : meters <= 150 ? 18 : meters <= 800 ? 17 : 16;
};

export const NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS = 12000;
export const NAVIGATION_ROUTE_RETRY_MS = 10000;
export const NAVIGATION_ROUTE_RETAIN_MS = 60000;
export const NAVIGATION_ROUTE_CORRIDOR_METERS = 45;

// Keep diagnostic codes only; the original error may contain a request or coordinates.
export function navigationRouteFailureCode(error) {
    const value = typeof error === 'string' ? error : [error?.code, error?.status, error?.message].filter(Boolean).join(' ');
    return value.toUpperCase().match(/OVER_QUERY_LIMIT|REQUEST_DENIED|INVALID_REQUEST|ZERO_RESULTS|NOT_FOUND|UNKNOWN_ERROR|MAX_WAYPOINTS_EXCEEDED|ROUTE_TIMEOUT|SERVICE_TIMEOUT|EMPTY_RESULT|NETWORK_ERROR/)?.[0] || 'UNKNOWN_ERROR';
}

export function navigationRouteRetryDelay(result) {
    const code = result?.failureCode;
    const base = ['REQUEST_DENIED', 'INVALID_REQUEST', 'MAX_WAYPOINTS_EXCEEDED'].includes(code) ? 30000
        : code === 'OVER_QUERY_LIMIT' ? 15000
        : ['ZERO_RESULTS', 'NOT_FOUND', 'EMPTY_RESULT'].includes(code) ? 5000 : 3000;
    const attempts = Math.max(1, Math.min(5, Number(result?.failureCount) || 1));
    return Math.min(30000, base * 2 ** (attempts - 1));
}

// Keep the last actual successful response isolated to the same ride/leg/destination.
// Repeated failures never refresh its original timestamp or duplicate its data.
export function mergeNavigationRouteResult(previous, result) {
    if (!result?.routeSession) return result;
    const sameSession = previous?.routeSession === result.routeSession;
    if (sameSession && previous.requestId > result.requestId) return previous;
    if (result.status !== 'unavailable') return result;
    if (sameSession && previous.requestId === result.requestId
        && ['ready', 'unavailable', 'near-destination'].includes(previous.status)) return previous;
    const lastReadyRoute = sameSession
        ? previous.status === 'ready' ? previous : previous.lastReadyRoute || null
        : null;
    return {
        ...result,
        steps: [],
        failedAt: Number.isFinite(result.failedAt) ? result.failedAt : Date.now(),
        failureCode: navigationRouteFailureCode(result.failureCode),
        failureCount: sameSession && previous.status === 'unavailable' ? (previous.failureCount || 1) + 1 : 1,
        lastReadyRoute,
    };
}

// Distance to a REAL road polyline (not a straight line to the destination).
// Local metric projection is sufficient for the small retention corridor.
export function navigationDistanceToRoute(position, path) {
    if (!finitePosition(position) || !Array.isArray(path) || path.length < 2) return Infinity;
    const scaleX = 111320 * Math.cos(position.lat * Math.PI / 180);
    const local = point => ({
        x: longitudeDelta(point.lng, position.lng) * scaleX,
        y: (point.lat - position.lat) * 111320,
    });
    let nearest = Infinity;
    for (let i = 1; i < path.length; i++) {
        if (!finitePosition(path[i - 1]) || !finitePosition(path[i])) continue;
        const a = local(path[i - 1]);
        const b = local(path[i]);
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = dx * dx + dy * dy;
        const t = len > 0 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len)) : 0;
        nearest = Math.min(nearest, Math.hypot(a.x + dx * t, a.y + dy * t));
    }
    return nearest;
}

export function canRetainNavigationRoute(route, position, now) {
    return route?.status === 'ready' && Number.isFinite(route.calculatedAt)
        && now >= route.calculatedAt && now - route.calculatedAt <= NAVIGATION_ROUTE_RETAIN_MS
        && hasFreshNavigationFix(position, now)
        && Number.isFinite(position.accuracyM) && position.accuracyM <= 35
        && navigationDistanceToRoute(position, route.overviewPath) + position.accuracyM <= NAVIGATION_ROUTE_CORRIDOR_METERS;
}

// During retry only display the last real route as an explicitly approximate
// reference. Never issue an old turn or turn on voice/route-based arrival.
export function navigationRouteView(result, position, now = Date.now()) {
    if (result?.status !== 'unavailable') return result;
    const saved = result.lastReadyRoute;
    if (saved?.routeSession !== result.routeSession || !canRetainNavigationRoute(saved, position, now)) return result;
    return {
        ...result, status: 'retrying', estimatedAt: saved.calculatedAt,
        duration: saved.duration, distance: saved.distance,
        overviewPath: saved.overviewPath, steps: [], next_step: null,
    };
}

// A moving GPS must not cancel an outstanding Directions request. A watchdog
// also releases the request slot if the service never initializes.
export function shouldRequestNavigationRoute(previous, position, now, result) {
    if (!hasFreshNavigationFix(position, now)) return false;
    if (!previous) return true;
    const pending = result?.requestId !== previous.requestedAt;
    if (pending) return now - previous.requestedAt >= NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS + 3000;
    if (result?.status === 'unavailable' && Number.isFinite(result.failedAt)) {
        return now - result.failedAt >= navigationRouteRetryDelay(result);
    }
    return shouldRefreshRoutingOrigin(previous, position, now, result?.status === 'unavailable');
}

// Refresh only real GPS samples; never turn an old cached sample into a fresh fix.
export function shouldRecoverNavigationFix(location, lastAttempt, now) {
    return now - lastAttempt >= 8000
        && (!hasFreshNavigationFix(location, now) || now - location.measuredAt >= 8000);
}
export function isNewNavigationFix(location, previous, now = Date.now()) {
    return hasFreshNavigationFix(location, now) && (!Number.isFinite(previous?.measuredAt) || location.measuredAt > previous.measuredAt);
}

function distanceMeters(a, b) {
    if (!finitePosition(a) || !finitePosition(b)) return Infinity;
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
        + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(longitudeDelta(b.lng, a.lng) * rad / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// Arrival is guidance only, not a ride-state transition. Require a genuine,
// accurate fix close to the selected pickup/dropoff and a low vehicle speed.
// A recent short remaining route corroborates the wider arrival radius.
export function navigationArrivalPrompt(route, location, destination, navStep, now = Date.now()) {
    if (![1, 2].includes(navStep) || !hasFreshNavigationFix(location, now)
        || !Number.isFinite(location.accuracyM) || location.accuracyM > 25) return null;
    const meters = distanceMeters(location, destination);
    const speed = location.speedMps;
    if (Number.isFinite(speed) && speed >= 0 && speed > 5) return null;
    const recentShortRoute = route?.status === 'ready'
        && Number.isFinite(route.distance?.value) && route.distance.value >= 0 && route.distance.value <= 35
        && now - route.calculatedAt >= 0 && now - route.calculatedAt <= 15000
        && distanceMeters(location, route.routeAnchor) <= 25;
    const close = Number.isFinite(speed) && speed >= 0
        ? (meters <= 25 || (meters <= 40 && recentShortRoute))
        : (meters <= 15 && location.accuracyM <= 15);
    if (!close) return null;
    return { key: 'arrival', text: navStep === 1 ? 'Has llegado al punto de recogida' : 'Has llegado a tu destino' };
}

// Limit route refreshes in the experimental view while leaving the vehicle GPS live.
// This reduces duplicate requests; it is not a substitute for Navigation SDK map matching.
export function shouldRefreshRoutingOrigin(previous, position, now, retryNeeded = false) {
    if (!Number.isFinite(position?.lat) || !Number.isFinite(position?.lng)) return false;
    if (!previous) return true;
    const age = now - previous.requestedAt;
    if (retryNeeded) return age >= NAVIGATION_ROUTE_RETRY_MS;
    const dy = (position.lat - previous.lat) * 111320;
    const dx = (position.lng - previous.lng) * 111320 * Math.cos(position.lat * Math.PI / 180);
    const meters = Math.hypot(dx, dy);
    return (age >= 4000 && meters >= 12) || (age >= 20000 && meters >= 3);
}


// Keep manual map exploration temporary; repeated gestures extend the window.
// Injected timers let tests verify disengage/re-engage without real time delays.
export const NAVIGATION_FOLLOW_RESUME_MS = 6000;
export function createNavigationFollowTimeout(onResume, {
    setTimer = setTimeout, clearTimer = clearTimeout, delay = NAVIGATION_FOLLOW_RESUME_MS
} = {}) {
    let timer = null;
    const cancel = () => {
        if (timer !== null) clearTimer(timer);
        timer = null;
    };
    return {
        cancel,
        schedule() {
            cancel();
            timer = setTimer(() => { timer = null; onResume(); }, delay);
        }
    };
}

// All rectangles are in CSS viewport pixels. Keep the vehicle in the lower
// portion of the actual unobstructed gap, leaving room for the route ahead.
export function navigationViewportAnchor(viewport, upperCard, lowerCard, guidance = true) {
    const { width, height, top } = viewport;
    if (!guidance || !upperCard || !lowerCard) return { x: width / 2, y: height / 2 };
    const upper = Math.min(height, Math.max(0, upperCard.bottom - top));
    const lower = Math.min(height, Math.max(0, lowerCard.top - top));
    const gap = Math.max(0, lower - upper);
    const margin = Math.min(42, gap / 2);
    const y = Math.min(lower - margin, Math.max(upper + margin, upper + gap * 0.62));
    return { x: width / 2, y: Math.max(0, Math.min(height, gap > 0 ? y : (upper + lower) / 2)) };
}

const finitePosition = point => Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90
    && Number.isFinite(point?.lng) && Math.abs(point.lng) <= 180;
const longitudeDelta = (a, b) => ((a - b + 540) % 360) - 180;

// The projection returns the ground coordinate currently at the desired
// screen pixel. Translate the current map center by its displacement from
// the live vehicle. This works with the map's actual rotation/tilt and layer.
export function navigationCameraCenter({ center, position, projected, anchor, anchorGround, width, height }) {
    if (!finitePosition(position)) return null;
    if (!finitePosition(center)) return position;
    if (!projected || !Number.isFinite(projected.x) || !Number.isFinite(projected.y)
        || !finitePosition(anchorGround)
        || Math.abs(projected.x - anchor.x) > width
        || Math.abs(projected.y - anchor.y) > height) {
        // Reacquire a vehicle far outside the map before applying its inset.
        return Math.abs(center.lat - position.lat) < 0.0000001
            && Math.abs(longitudeDelta(center.lng, position.lng)) < 0.0000001 ? null : position;
    }
    if (Math.hypot(projected.x - anchor.x, projected.y - anchor.y) <= 5) return null;
    const next = {
        lat: Math.max(-85, Math.min(85, center.lat + position.lat - anchorGround.lat)),
        lng: longitudeDelta(center.lng + longitudeDelta(position.lng, anchorGround.lng), 0)
    };
    return Math.abs(center.lat - next.lat) < 0.0000001 && Math.abs(longitudeDelta(center.lng, next.lng)) < 0.0000001 ? null : next;
}

// A short virtual point in the direction of the GPS bearing is used ONLY
// to establish the marker's rotation on screen, never to move/snap the car.
export function navigationHeadingPoint(position, heading, distanceMeters = 30) {
    if (!finitePosition(position) || !Number.isFinite(heading)
        || !Number.isFinite(distanceMeters) || distanceMeters <= 0) return null;
    const rad = Math.PI / 180;
    const lat = position.lat * rad;
    const lng = position.lng * rad;
    const bearing = normalizeHeading(heading) * rad;
    const delta = distanceMeters / 6371000;
    const nextLat = Math.asin(Math.max(-1, Math.min(1,
        Math.sin(lat) * Math.cos(delta) + Math.cos(lat) * Math.sin(delta) * Math.cos(bearing)
    )));
    const nextLng = lng + Math.atan2(Math.sin(bearing) * Math.sin(delta) * Math.cos(lat),
        Math.cos(delta) - Math.sin(lat) * Math.sin(nextLat));
    return { lat: nextLat / rad, lng: longitudeDelta(nextLng / rad, 0) };
}
