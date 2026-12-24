import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { APIProvider, Map, AdvancedMarker, Pin, useMap, useMapsLibrary, MapControl, ControlPosition } from '@vis.gl/react-google-maps';
import { supabase } from '../services/supabase';
import { FEATURES } from '../config/features';

// Import Realistic Icons
import { MotoIcon, StandardIcon, VanIcon, PassengerPin, DestinationPin } from '../assets/markers';
import { getNavigationVehicleMarker } from '../assets/navigationMarkers';
import { resolveVehicleMarkerRotation } from '../utils/vehicleMarkerRotation';
import { normalizeRouteWaypoints } from '../utils/routeWaypoints';
import { createNavigationFollowTimeout, hasFreshNavigationFix, headingDifference, navigationArrivalPrompt, navigationEtaText, navigationMarkerHeading, navigationZoom, NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS, shouldRequestNavigationRoute, navigationRouteFailureCode, mergeNavigationRouteResult, navigationRouteView } from '../utils/driverNavigationPreview';
import DriverFollowCamera from './DriverFollowCamera';
const EMPTY_WAYPOINTS = [];

// Fallback Center
const HIGUEROTE_CENTER = { lat: 10.4850, lng: -66.0950 };

const isValidCoordinate = (coord) => {
    return coord &&
        typeof coord.lat === 'number' && !isNaN(coord.lat) &&
        typeof coord.lng === 'number' && !isNaN(coord.lng);
};

// New north-facing assets follow the GPS bearing; legacy motorcycle artwork
// is a side profile and remains upright to avoid looking fallen.
const VehicleIconWithHeading = ({
    heading, type, isLarge, navigationStyle = false, passengerMarker = false, mapHeading = 0,
}) => {
    // Reuse the overhead artwork in passenger maps without enabling driver-only
    // navigation, camera or GPS recovery behavior. Passenger markers are screen
    // icons, so compensate their compass bearing for manual map rotation.
    const useNewMarker = navigationStyle || passengerMarker;
    const screenHeading = passengerMarker ? navigationMarkerHeading(heading, mapHeading, null) : heading;
    const smoothHeading = useSmoothHeading(screenHeading);
    const rotation = resolveVehicleMarkerRotation({ heading: smoothHeading, type, navigationPreview: useNewMarker });
    const navigationMarker = useNewMarker ? getNavigationVehicleMarker(type) : null;

    return (
        <div
            style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
                transition: navigationStyle ? 'none' : 'transform 0.3s ease-out',
                pointerEvents: 'none'
            }}
        >
            <img
                src={navigationMarker?.src || getIconForType(type)}
                className={`${navigationStyle ? 'w-[68px] h-[68px] drop-shadow-[0_2px_3px_rgba(0,0,0,0.8)]' : isLarge ? 'w-16 h-16 drop-shadow-2xl' : 'w-10 h-10 drop-shadow-2xl'} object-contain`}
                alt={navigationMarker ? `Marcador de ${navigationMarker.kind}` : 'vehicle'}
            />
        </div>
    );
};

const getIconForType = (type) => {
    switch (type) {
        case 'moto': return MotoIcon;
        case 'camioneta':
        case 'van': return VanIcon;
        default: return StandardIcon;
    }
};


const Directions = ({ origin, destination, waypoints = EMPTY_WAYPOINTS, onRouteData, routeColor, navigationPreview, routeSession, showNavigationRoute }) => {
    const map = useMap();
    const routesLibrary = useMapsLibrary('routes');
    const [directionsService, setDirectionsService] = useState(null);
    const [directionsRenderer, setDirectionsRenderer] = useState(null);
    const [routes, setRoutes] = useState([]);

    useEffect(() => {
        if (!routesLibrary || !map) return;
        setDirectionsService(new routesLibrary.DirectionsService());
        const renderer = new routesLibrary.DirectionsRenderer({
            map,
            suppressMarkers: true, // We will use custom markers
            preserveViewport: true, // IMPORTANT: Don't jump zoom on every GPS update
            polylineOptions: {
                strokeColor: routeColor || '#22c55e', // Default or Custom
                strokeOpacity: 1.0,
                strokeWeight: navigationPreview ? 9 : 6,
            }
        });
        setDirectionsRenderer(renderer);
        return () => renderer.setMap(null);
    }, [routesLibrary, map, navigationPreview, routeColor]);

    // A failed refresh does not erase a last valid polyline. The live GPS
    // and the retained route's age/corridor decide whether it stays visible.
    useEffect(() => {
        if (navigationPreview && directionsRenderer) {
            directionsRenderer.setMap(showNavigationRoute ? map : null);
        }
    }, [navigationPreview, directionsRenderer, showNavigationRoute, map]);

    useEffect(() => {
        if (!directionsService || !directionsRenderer || !origin || !destination) return;

        const emit = data => onRouteData?.(navigationPreview
            ? { ...data, requestId: origin.requestedAt, routeSession } : data);
        // Prevent routing if origin is same as destination (within small threshold)
        const isSameLoc = Math.abs(origin.lat - destination.lat) < 0.0001 && Math.abs(origin.lng - destination.lng) < 0.0001;
        if (isSameLoc) {
            if (navigationPreview) {
                directionsRenderer.setMap(null);
                emit({ status: 'near-destination', steps: [] });
            }
            return;
        }

        let cancelled = false;
        const fail = reason => {
            if (cancelled || !navigationPreview) return;
            cancelled = true;
            const failureCode = navigationRouteFailureCode(reason);
            console.warn('[higo-route] unavailable:', failureCode);
            emit({ status: 'unavailable', steps: [], failureCode, failedAt: Date.now() });
        };
        const timeout = navigationPreview ? setTimeout(() => fail('ROUTE_TIMEOUT'), NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS) : null;
        Promise.resolve().then(() => directionsService.route({
            origin: { lat: origin.lat, lng: origin.lng },
            destination: { lat: destination.lat, lng: destination.lng },
            waypoints: normalizeRouteWaypoints(waypoints).map((stop) => ({
                location: { lat: stop.lat, lng: stop.lng },
                stopover: true,
            })),
            optimizeWaypoints: false,
            travelMode: 'DRIVING',
            provideRouteAlternatives: false
        })).then(response => {
            if (cancelled) return;
            clearTimeout(timeout);
            const legs = response.routes?.[0]?.legs || [];
            const firstLeg = legs[0];
            const overviewPath = response.routes?.[0]?.overview_path || [];
            if (navigationPreview && (!firstLeg || (!overviewPath.length && !firstLeg.steps?.length))) {
                fail('EMPTY_RESULT');
                return;
            }
            let routeData = null;
            if (firstLeg && onRouteData) {
                const nextStep = firstLeg.steps?.[0];
                let nextHeading = 0;
                if (nextStep) {
                    const s = nextStep.start_location;
                    const e = nextStep.end_location;
                    nextHeading = Math.atan2(e.lng() - s.lng(), e.lat() - s.lat()) * 180 / Math.PI;
                }

                // Steps completas para turn-by-turn voice nav. Google
                // devuelve `instructions` con HTML (ej: "Turn <b>right</b>");
                // limpiamos para que TTS pronuncie texto plano.
                const stripHtml = (html) => {
                    if (!html) return '';
                    return html
                        .replace(/<div[^>]*>/gi, '. ')
                        .replace(/<\/div>/gi, '')
                        .replace(/<br\s*\/?>/gi, '. ')
                        .replace(/<[^>]+>/g, '')
                        .replace(/&nbsp;/g, ' ')
                        .replace(/&amp;/g, '&')
                        .replace(/&lt;/g, '<')
                        .replace(/&gt;/g, '>')
                        .replace(/\s+/g, ' ')
                        .trim();
                };

                const stepsForNav = legs.flatMap((leg, legIndex) => (leg.steps || []).map(step => ({
                    instruction:     stripHtml(step.instructions),
                    htmlInstruction: step.instructions,
                    distance:        step.distance,
                    duration:        step.duration,
                    maneuver:        step.maneuver,
                    legIndex,
                    start_location:  { lat: step.start_location.lat(), lng: step.start_location.lng() },
                    end_location:    { lat: step.end_location.lat(),   lng: step.end_location.lng() },
                })));
                const totalDistance = legs.reduce((sum, leg) => sum + Number(leg.distance?.value || 0), 0);
                const totalDuration = legs.reduce((sum, leg) => sum + Number(leg.duration?.value || 0), 0);
                const finalLeg = legs[legs.length - 1];

                routeData = {
                    ...(navigationPreview ? { status: 'ready', calculatedAt: Date.now(), routeAnchor: { lat: origin.lat, lng: origin.lng } } : {}),
                    duration: { value: totalDuration, text: `${Math.max(1, Math.round(totalDuration / 60))} min` },
                    distance: { value: totalDistance, text: `${(totalDistance / 1000).toFixed(1)} km` },
                    end_location: finalLeg.end_location,
                    start_location: firstLeg.start_location,
                    overviewPath: overviewPath.map(p => ({ lat: p.lat(), lng: p.lng() })),
                    steps: stepsForNav,
                    next_step: nextStep ? {
                        instruction: nextStep.instructions,
                        distance: nextStep.distance,
                        maneuver: nextStep.maneuver,
                        heading: nextHeading
                    } : null
                };
            }
            // Never overwrite a successful polyline with a response that
            // failed validation or could not be parsed.
            if (navigationPreview) directionsRenderer.setMap(map);
            directionsRenderer.setDirections(response);
            setRoutes(response.routes);
            if (routeData) emit(routeData);
        }).catch(e => {
            if (!cancelled) {
                clearTimeout(timeout);
                if (navigationPreview) fail(e);
                else console.error("Directions request failed", e);
            }
        });
        return () => { cancelled = true; clearTimeout(timeout); };
        // Coordinates rather than object identity: a panel re-render must not bill a new route.
    }, [directionsService, directionsRenderer, origin?.lat, origin?.lng, origin?.requestedAt, destination?.lat, destination?.lng, waypoints, onRouteData, routeColor, navigationPreview, routeSession, map]);

    return null;
};

// Custom Hook for Smooth Position Interpolation
const useSmoothPosition = (targetPos, speedFactor = 0.1) => {
    const [currentPos, setCurrentPos] = useState(targetPos || { lat: 0, lng: 0 });
    const requestRef = useRef();
    const targetRef = useRef(targetPos);

    // Sync target ref
    useEffect(() => {
        targetRef.current = targetPos;
    }, [targetPos]);

    const animate = useCallback(() => {
        if (!targetRef.current) return;

        setCurrentPos(prev => {
            if (!prev) return targetRef.current;

            const latDiff = targetRef.current.lat - prev.lat;
            const lngDiff = targetRef.current.lng - prev.lng;

            // If close enough, snap to target to save CPU
            if (Math.abs(latDiff) < 0.000005 && Math.abs(lngDiff) < 0.000005) {
                return targetRef.current;
            }

            // Lerp (Linear Interpolation) with Decay
            return {
                lat: prev.lat + latDiff * speedFactor,
                lng: prev.lng + lngDiff * speedFactor
            };
        });

        requestRef.current = requestAnimationFrame(animate);
    }, [speedFactor]);

    useEffect(() => {
        if (targetPos) {
            requestRef.current = requestAnimationFrame(animate);
        }
        return () => cancelAnimationFrame(requestRef.current);
    }, [animate, targetPos]);

    return currentPos;
};

// Helper to snap a coordinate to a polyline path
const snapToPolyline = (point, path, thresholdMeters = 45) => {
    if (!path || path.length < 2) return point;

    let minDistance = Infinity;
    let snappedPoint = point;

    for (let i = 0; i < path.length - 1; i++) {
        const p1 = path[i];
        const p2 = path[i + 1];

        // Closest point on segment
        const closest = getClosestPointOnSegment(point, p1, p2);
        const dist = getDistanceInMeters(point, closest);

        if (dist < minDistance) {
            minDistance = dist;
            snappedPoint = closest;
        }
    }

    // Only snap if within threshold (e.g. 30 meters)
    return minDistance < thresholdMeters ? snappedPoint : point;
};

const getClosestPointOnSegment = (p, p1, p2) => {
    const x = p.lat, y = p.lng;
    const x1 = p1.lat, y1 = p1.lng;
    const x2 = p2.lat, y2 = p2.lng;

    const dx = x2 - x1;
    const dy = y2 - y1;

    if (dx === 0 && dy === 0) return p1;

    let t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
    t = Math.max(0, Math.min(1, t));

    return { lat: x1 + t * dx, lng: y1 + t * dy };
};

const getDistanceInMeters = (p1, p2) => {
    const R = 6371000; // Earth radius in meters
    const dLat = (p2.lat - p1.lat) * Math.PI / 180;
    const dLng = (p2.lng - p1.lng) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(p1.lat * Math.PI / 180) * Math.cos(p2.lat * Math.PI / 180) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
};

// Custom Hook for Smooth Heading (Shortest Path)
const useSmoothHeading = (targetHeading) => {
    const [displayHeading, setDisplayHeading] = useState(targetHeading || 0);
    const prevHeadingRef = useRef(targetHeading || 0);

    useEffect(() => {
        if (targetHeading === undefined || targetHeading === null) return;

        let current = prevHeadingRef.current;
        let target = targetHeading;

        // Calculate shortest path
        let delta = target - current;
        // Normalize delta to [-180, 180]
        while (delta <= -180) delta += 360;
        while (delta > 180) delta -= 360;

        const newHeading = current + delta;

        setDisplayHeading(newHeading);
        prevHeadingRef.current = newHeading;
    }, [targetHeading]);

    return displayHeading;
};

// Wrapper Component for Animated Vehicle
const AnimatedVehicleMarker = ({ position, heading, icon, type, zIndex, children }) => {
    // Smooth the position input
    // Balanced factor (0.12) to stay faithful to GPS without excessive lag
    const smoothPos = useSmoothPosition(position, 0.12);

    // Also smooth the rotation?
    // CSS transition handles rotation well enough usually, but let's stick to CSS for rotation provided by parent

    if (!smoothPos) return null;

    return (
        <AdvancedMarker
            position={smoothPos}
            zIndex={zIndex || 50}
        >
            <div style={{ position: 'relative', width: 0, height: 0 }}>
                {children}
            </div>
        </AdvancedMarker>
    );
};

// VehicleIcon Component REMOVED to simplify hook logic.
// Using inline CSS transitions instead.

const MapContent = ({
    selectedRide, onRideSelect, showPin, markersProp, center, origin, heading,
    destination, assignedDriver, destinationIconType, onRouteData, className,
    routeColor, isDriver, vehicleType, enableSimulation, activeRideId, navStep, navigationPreview = false,
    navigationStyle = navigationPreview
}) => {
    const map = useMap();
    const [isFollowing, setIsFollowing] = useState(true);
    const [cameraRevision, setCameraRevision] = useState(0);
    const followTimeoutRef = useRef(null);
    const resumeNavigationFollow = useCallback(() => {
        followTimeoutRef.current?.cancel();
        setIsFollowing(true);
        setCameraRevision(previous => previous + 1);
    }, []);
    const pauseNavigationFollow = useCallback(() => {
        setIsFollowing(false);
        followTimeoutRef.current?.schedule();
    }, []);
    useEffect(() => {
        if (!navigationStyle) return;
        const timeout = createNavigationFollowTimeout(resumeNavigationFollow);
        followTimeoutRef.current = timeout;
        const onVisible = () => {
            if (document.visibilityState === 'visible') resumeNavigationFollow();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            timeout.cancel();
            followTimeoutRef.current = null;
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [navigationStyle, resumeNavigationFollow]);
    const [mapHeading, setMapHeading] = useState(0);
    const [projectedVehicleHeading, setProjectedVehicleHeading] = useState(null);
    const [mapTilt, setMapTilt] = useState(0);
    // La navegación conserva la vista satelital híbrida nativa de Higo.
    const [mapTypeId, setMapTypeId] = useState('hybrid');
    const [navigationColorScheme] = useState(() => {
        const hour = new Date().getHours();
        return hour >= 19 || hour < 6 ? 'DARK' : 'LIGHT';
    });
    const lastInteractionTime = useRef(0);
    const lastForceFollowTime = useRef(0);
    const prevOriginRef = useRef(null);
    const prevNavStepRef = useRef(navStep);
    const prevRideIdRef = useRef(activeRideId);

    // Reset following when ride or destination changes (Force centered view)
    useEffect(() => {
        const isNavigationActive = !!(activeRideId || navStep > 0);
        const navStateChanged = activeRideId !== prevRideIdRef.current || navStep !== prevNavStepRef.current;

        if (destination || (isNavigationActive && navStateChanged)) {
            if (navigationStyle) resumeNavigationFollow();
            else {
                setIsFollowing(true);
                setMapTilt(45);
            }
            lastForceFollowTime.current = Date.now();
        }
        prevNavStepRef.current = navStep;
        prevRideIdRef.current = activeRideId;
    }, [destination?.lat, destination?.lng, activeRideId, navStep, navigationStyle, resumeNavigationFollow]);

    // Also reset when entering "Online" mode (origin first arrival)
    useEffect(() => {
        if (origin && !prevOriginRef.current && isValidCoordinate(origin)) {
            if (navigationStyle) resumeNavigationFollow();
            else setIsFollowing(true);
            lastForceFollowTime.current = Date.now();
        }
        prevOriginRef.current = origin;
    }, [origin?.lat, origin?.lng, navigationStyle, resumeNavigationFollow]);

    // SYNC MAP POSITION & ORIENTATION: Follow vehicle in 3D
    useEffect(() => {
        if (!map || !isFollowing || navigationStyle) return;

        let target = null;
        let vHeading = 0;

        if (isDriver && origin && isValidCoordinate(origin)) {
            target = origin;
            vHeading = heading;
        } else if (assignedDriver && isValidCoordinate(assignedDriver)) {
            target = { lat: assignedDriver.lat, lng: assignedDriver.lng };
            vHeading = assignedDriver.heading;
        }

        if (target) {
            map.panTo(target);
            if (vHeading !== undefined) {
                setMapHeading(vHeading);
            }
        }
    }, [map, isFollowing, isDriver, origin, heading, assignedDriver, navigationStyle]);

    // Route Data for ETA Bubble
    const [rawRouteInfo, setRouteInfo] = useState(null);
    const routeSession = navigationPreview ? `${activeRideId}:${navStep}:${destination?.lat}:${destination?.lng}` : null;
    const routeResult = navigationPreview && rawRouteInfo?.routeSession !== routeSession ? null : rawRouteInfo;
    const [routeClock, setRouteClock] = useState(Date.now);
    useEffect(() => {
        if (!navigationPreview || routeResult?.status !== 'unavailable' || !routeResult.lastReadyRoute) return;
        setRouteClock(Date.now());
        const timer = setInterval(() => setRouteClock(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [navigationPreview, routeResult]);
    const routeInfo = useMemo(() => navigationPreview
        ? navigationRouteView(routeResult, origin, Math.max(routeClock, Date.now()))
        : routeResult, [navigationPreview, routeResult, origin?.lat, origin?.lng, origin?.measuredAt, origin?.accuracyM, routeClock]);
    const recordRouteResult = useCallback(result => setRouteInfo(previous => mergeNavigationRouteResult(previous, result)), []);
    const [routingOrigin, setRoutingOrigin] = useState(null);
    useEffect(() => {
        if (!navigationPreview || !isValidCoordinate(origin) || !isValidCoordinate(destination)) return;
        const refresh = () => {
            const now = Date.now();
            setRoutingOrigin(previous => shouldRequestNavigationRoute(
                previous?.routeSession === routeSession ? previous : null, origin, now, routeResult)
                ? { ...origin, requestedAt: now, routeSession } : previous);
        };
        refresh();
        const timer = setInterval(refresh, 1000);
        return () => clearInterval(timer);
    }, [navigationPreview, origin?.lat, origin?.lng, origin?.measuredAt, origin?.accuracyM, routeSession, routeResult]);
    // A missing Maps routes library must also leave "Calculando ruta" after a
    // bounded interval; Directions may not have initialized its own timer.
    useEffect(() => {
        if (!navigationPreview || routingOrigin?.routeSession !== routeSession
            || routeResult?.requestId === routingOrigin.requestedAt) return;
        const requestId = routingOrigin.requestedAt;
        const timer = setTimeout(() => recordRouteResult({
            status: 'unavailable', steps: [], routeSession, requestId,
            failureCode: 'SERVICE_TIMEOUT', failedAt: Date.now(),
        }), Math.max(0, requestId + NAVIGATION_ROUTE_REQUEST_TIMEOUT_MS + 1000 - Date.now()));
        return () => clearTimeout(timer);
    }, [navigationPreview, routeSession, routingOrigin, routeResult?.requestId, recordRouteResult]);
    const desiredZoom = navigationZoom(routeInfo);
    const etaText = navigationPreview && navigationArrivalPrompt(routeInfo, origin, destination, navStep)
        ? null : navigationEtaText(routeInfo);
    // The experimental camera owns orientation, automatic zoom and inset.

    // Bubble up route info
    useEffect(() => {
        if (routeInfo && onRouteData) {
            onRouteData(navigationPreview ? { ...routeInfo, navigationRideId: activeRideId, navigationStep: navStep } : routeInfo);
        }
    }, [routeInfo, onRouteData, navigationPreview, activeRideId, navStep]);

    // Drivers State (Simulated)
    const [drivers, setDrivers] = useState([]);

    // Imperative Center Control to allow gestures
    useEffect(() => {
        if (map && center && !showPin) {
            map.panTo(center);
        }
    }, [map, center, showPin]);

    // Initialize Real Drivers (Real-time from Supabase)
    useEffect(() => {
        if (assignedDriver) {
            setDrivers([]);
            return;
        }

        const fetchOnlineDrivers = async () => {
            const ninetySecondsAgo = new Date(Date.now() - 90000).toISOString();
            const { data } = await supabase
                .from('profiles')
                .select('id, vehicle_type, vehicle_brand, vehicle_model, vehicle_color, curr_lat, curr_lng, heading, status, updated_at')
                .eq('role', 'driver')
                .eq('status', 'online')
                .gt('updated_at', ninetySecondsAgo);

            if (data) {
                const mapped = data
                    .filter(d => d.curr_lat && d.curr_lng)
                    .map(d => ({
                        id: d.id,
                        lat: d.curr_lat,
                        lng: d.curr_lng,
                        type: (d.vehicle_type || 'standard').toLowerCase(),
                        heading: d.heading || 0,
                        name: d.vehicle_model || 'Higo Driver',
                        lastUpdate: d.updated_at
                    }));
                setDrivers(mapped);
            }
        };

        fetchOnlineDrivers();

        const channel = supabase
            .channel('public:drivers_map_v2')
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: "role=eq.driver" }, (payload) => {
                const newDriver = payload.new;
                setDrivers(prev => {
                    if (newDriver.status !== 'online') {
                        return prev.filter(d => d.id !== newDriver.id);
                    }
                    if (newDriver.curr_lat && newDriver.curr_lng) {
                        const driverData = {
                            id: newDriver.id,
                            lat: newDriver.curr_lat,
                            lng: newDriver.curr_lng,
                            type: (newDriver.vehicle_type || 'standard').toLowerCase(),
                            heading: newDriver.heading || 0,
                            name: newDriver.vehicle_model || 'Higo Driver',
                            lastUpdate: newDriver.updated_at
                        };
                        const exists = prev.find(d => d.id === newDriver.id);
                        if (exists) {
                            return prev.map(d => d.id === newDriver.id ? driverData : d);
                        } else {
                            return [...prev, driverData];
                        }
                    }
                    return prev;
                });
            })
            .subscribe();

        const cleanupInterval = setInterval(() => {
            const now = Date.now();
            setDrivers(prev => prev.filter(d => {
                const age = now - new Date(d.lastUpdate || 0).getTime();
                return age < 90000;
            }));
        }, 30000);

        return () => {
            supabase.removeChannel(channel);
            clearInterval(cleanupInterval);
        };
    }, [assignedDriver]);

    return (
        <Map
            defaultCenter={HIGUEROTE_CENTER}
            defaultZoom={navigationPreview ? 17 : navigationStyle ? 16 : 15}
            renderingType={navigationStyle ? 'VECTOR' : undefined}
            colorScheme={navigationStyle ? navigationColorScheme : undefined}
            heading={navigationStyle ? undefined : mapHeading}
            tilt={navigationStyle ? undefined : mapTilt}
            mapTypeId={mapTypeId}
            onHeadingChange={(e) => {
                if (navigationStyle) {
                    setMapHeading(e.detail.heading);
                    return;
                }
                setMapHeading(e.detail.heading);
                // If user rotates manually while following, pause follow
                if (isFollowing && headingDifference(e.detail.heading, heading || 0) > 10) {
                    const now = Date.now();
                    if (now - lastForceFollowTime.current > 2000) {
                        setIsFollowing(false);
                    }
                }
            }}
            onTiltChange={(e) => {
                if (navigationStyle) {
                    setMapTilt(e.detail.tilt);
                    return;
                }
                setMapTilt(e.detail.tilt);
                if (isFollowing && Math.abs(e.detail.tilt - (mapTilt || 0)) > 5) {
                    const now = Date.now();
                    if (now - lastForceFollowTime.current > 2000) {
                        setIsFollowing(false);
                    }
                }
            }}
            mapId="DEMO_MAP_ID"
            options={{
                disableDefaultUI: true,
                zoomControl: false,
                rotateControl: true,
                tiltControl: true,
                streetViewControl: false,
                mapTypeControl: false,
                fullscreenControl: false,
                gestureHandling: 'greedy',
                // Allow two-finger rotation explicitly
                isFractionalZoomEnabled: true,
                headingInteractionEnabled: navigationStyle ? true : undefined,
                tiltInteractionEnabled: navigationStyle ? true : undefined,
                clickableIcons: navigationPreview ? false : undefined,
                styles: navigationStyle ? undefined : [
                    { elementType: "geometry", stylers: [{ color: "#242f3e" }] },
                    { elementType: "labels.text.stroke", stylers: [{ color: "#242f3e" }] },
                    { elementType: "labels.text.fill", stylers: [{ color: "#746855" }] },
                    { featureType: "road", elementType: "geometry", stylers: [{ color: "#38414e" }] },
                    { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#212a37" }] },
                    { featureType: "road", elementType: "labels.text.fill", stylers: [{ color: "#9ca5b3" }] },
                    { featureType: "water", elementType: "geometry", stylers: [{ color: "#17263c" }] },
                ]
            }}
            onDragstart={() => {
                if (navigationStyle) {
                    pauseNavigationFollow();
                    return;
                }
                const now = Date.now();
                if (now - lastForceFollowTime.current < 2000) return;
                setIsFollowing(false);
                lastInteractionTime.current = now;
            }}
            onDrag={navigationStyle ? pauseNavigationFollow : undefined}
            onDragend={navigationStyle ? pauseNavigationFollow : undefined}
            className="w-full h-full"
        >
            {navigationStyle && isDriver && (
                <DriverFollowCamera following={isFollowing} position={isValidCoordinate(origin) ? origin : null}
                    heading={heading} guidance={navigationPreview} desiredZoom={desiredZoom}
                    revision={cameraRevision} onManualInteraction={pauseNavigationFollow}
                    onScreenHeading={setProjectedVehicleHeading} />
            )}
            {/* Drivers */}
            {!assignedDriver && !isDriver && drivers.map(driver => (
                <AnimatedVehicleMarker
                    key={driver.id}
                    position={{ lat: driver.lat, lng: driver.lng }}
                    zIndex={50}
                >
                    <VehicleIconWithHeading
                        heading={driver.heading}
                        type={driver.type}
                        passengerMarker={FEATURES.driverNavigationPreview}
                        mapHeading={mapHeading}
                    />
                </AnimatedVehicleMarker>
            ))}

            {/* Assigned Driver */}
            {assignedDriver && !isDriver && isValidCoordinate({ lat: assignedDriver.lat, lng: assignedDriver.lng }) && (
                <AnimatedVehicleMarker
                    position={snapToPolyline({ lat: assignedDriver.lat, lng: assignedDriver.lng }, routeInfo?.overviewPath)}
                    zIndex={100}
                >
                    <div className="relative">
                        <div className="absolute -top-12 left-1/2 -translate-x-1/2 bg-black/80 text-white text-[10px] font-bold px-3 py-1.5 rounded-lg whitespace-nowrap mb-1 flex flex-col items-center">
                            <span>{assignedDriver.plate || "HIGO"}</span>
                            {etaText && <span className="text-green-400 text-[9px]">{etaText}</span>}
                        </div>
                        <VehicleIconWithHeading
                            heading={assignedDriver.heading}
                            type={assignedDriver.type || 'standard'}
                            passengerMarker={FEATURES.driverNavigationPreview}
                            mapHeading={mapHeading}
                            isLarge
                        />
                    </div>
                </AnimatedVehicleMarker>
            )}

            {/* Origin Marker */}
            {origin && !showPin && !assignedDriver && !isDriver && isValidCoordinate(origin) && (
                <AdvancedMarker position={origin}>
                    <div className="relative -mt-10 flex items-center justify-center">
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <div className="w-32 h-32 border border-blue-500/30 rounded-full animate-ping [animation-duration:2s]"></div>
                        </div>
                        <img src={PassengerPin} className="w-12 h-12 object-contain drop-shadow-lg z-10" alt="Pickup" />
                    </div>
                </AdvancedMarker>
            )}

            {/* Driver Self Marker */}
            {isDriver && origin && isValidCoordinate(origin) && (navigationStyle ? (
                // Camera and the new marker use the same GPS coordinate;
                // avoid a separately delayed marker during large GPS updates.
                <AdvancedMarker position={origin} zIndex={100}>
                    <div style={{ position: 'relative', width: 0, height: 0 }}>
                        <VehicleIconWithHeading
                            heading={navigationMarkerHeading(heading, mapHeading, projectedVehicleHeading)}
                            type={vehicleType} isLarge navigationStyle
                        />
                    </div>
                </AdvancedMarker>
            ) : (
                <AnimatedVehicleMarker position={snapToPolyline(origin, routeInfo?.overviewPath)} zIndex={100}>
                    <VehicleIconWithHeading heading={heading || routeInfo?.next_step?.heading || 0} type={vehicleType} isLarge />
                </AnimatedVehicleMarker>
            ))}

            {/* Intermediate stop markers */}
            {normalizeRouteWaypoints(markersProp).map((stop, index) => (
                <AdvancedMarker key={stop.id} position={{ lat: stop.lat, lng: stop.lng }} zIndex={45}>
                    <div className="w-9 h-9 rounded-full bg-amber-500 text-black border-2 border-white shadow-xl flex items-center justify-center font-black text-sm" title={stop.address}>
                        {index + 1}
                    </div>
                </AdvancedMarker>
            ))}

            {/* Destination Marker */}
            {destination && !showPin && isValidCoordinate(destination) && (
                <AdvancedMarker position={destination}>
                    <div className="relative -mt-10">
                        <img
                            src={destinationIconType === 'passenger' ? PassengerPin : DestinationPin}
                            className="w-12 h-12 object-contain drop-shadow-2xl"
                            alt="Destination"
                        />
                        <div className="absolute bottom-0 left-1/2 -translate-x-1/2 w-4 h-1.5 bg-black/30 rounded-full blur-sm animate-pulse"></div>
                    </div>
                </AdvancedMarker>
            )}

            {/* ETA Bubble */}
            {etaText && destination && isValidCoordinate(destination) && (
                <AdvancedMarker position={destination} zIndex={50}>
                    <div className="mb-14 bg-[#1A1E29] text-white px-3 py-1.5 rounded-xl shadow-xl flex items-center gap-2 border border-white/10">
                        <div className="bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-md">
                            {etaText}
                        </div>
                        <div className="flex flex-col leading-none">
                            <span className="font-bold text-xs">Llegada</span>
                            <span className="text-[10px] text-gray-400">aprox.</span>
                        </div>
                    </div>
                </AdvancedMarker>
            )}

            {/* Directions */}
            {origin && destination && isValidCoordinate(origin) && isValidCoordinate(destination) && (!navigationPreview || routingOrigin?.routeSession === routeSession) && (
                <Directions
                    key={routeSession || 'legacy-route'}
                    routeSession={routeSession}
                    origin={navigationPreview ? routingOrigin : origin}
                    destination={destination}
                    waypoints={markersProp}
                    onRouteData={recordRouteResult}
                    routeColor={routeColor}
                    navigationPreview={navigationPreview}
                    showNavigationRoute={routeInfo?.status === 'ready' || routeInfo?.status === 'retrying'}
                />
            )}

            {/* UI Controls using MapControl for better placement and event handling */}
            <MapControl position={ControlPosition.LEFT_CENTER}>
                <div className="flex flex-col gap-3 ml-3">
                    {/* Zoom In (+) */}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            if (navigationPreview) pauseNavigationFollow();
                            if (map) map.setZoom(map.getZoom() + 1);
                        }}
                        className="bg-white/95 text-black p-2 rounded-full shadow-lg border border-gray-200 flex items-center justify-center transition-all active:scale-90"
                        style={{ width: '42px', height: '42px' }}
                    >
                        <span className="material-symbols-outlined text-2xl font-bold">add</span>
                    </button>

                    {/* Zoom Out (-) */}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            if (navigationPreview) pauseNavigationFollow();
                            if (map) map.setZoom(map.getZoom() - 1);
                        }}
                        className="bg-white/95 text-black p-2 rounded-full shadow-lg border border-gray-200 flex items-center justify-center transition-all active:scale-90"
                        style={{ width: '42px', height: '42px' }}
                    >
                        <span className="material-symbols-outlined text-2xl font-bold">remove</span>
                    </button>

                    {/* Compass (North Pointer) */}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            if (navigationStyle) {
                                pauseNavigationFollow();
                                map?.moveCamera({ heading: 0, tilt: 0 });
                            } else {
                                setMapHeading(0);
                                setMapTilt(0); // Reset tilt too for a flat view
                            }
                        }}
                        className="bg-white/95 text-black p-2 rounded-full shadow-lg border border-gray-200 flex items-center justify-center transition-all active:scale-90"
                        style={{ width: '42px', height: '42px' }}
                    >
                        <div style={{ transform: `rotate(${-mapHeading}deg)`, transition: 'transform 0.1s linear' }}>
                            <span className="material-symbols-outlined text-2xl text-red-600 font-bold">navigation</span>
                        </div>
                    </button>

                    {/* Satellite Toggle */}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            setMapTypeId(prev => prev === 'roadmap' ? 'hybrid' : 'roadmap');
                        }}
                        aria-label={mapTypeId === 'hybrid' ? 'Cambiar a mapa vial' : 'Cambiar a vista satelital'}
                        title={mapTypeId === 'hybrid' ? 'Mapa vial' : 'Vista satelital'}
                        className={`p-2 rounded-full shadow-lg border flex items-center justify-center transition-all active:scale-90 ${mapTypeId === 'hybrid' ? 'bg-blue-600 text-white border-blue-400' : 'bg-white/95 text-black border-gray-200'}`}
                        style={{ width: '42px', height: '42px' }}
                    >
                        <span className="material-symbols-outlined text-2xl">{mapTypeId === 'hybrid' ? 'map' : 'layers'}</span>
                    </button>

                    {/* Centrar Button (Now in Sidebar) */}
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            if (navigationStyle) resumeNavigationFollow();
                            else {
                                setIsFollowing(true);
                                setMapHeading(0);
                                setMapTilt(0);
                                lastForceFollowTime.current = Date.now();
                            }
                        }}
                        aria-label={isFollowing ? 'Seguimiento activo' : 'Volver a seguir el vehículo'}
                        className={`p-2 rounded-full shadow-lg border flex items-center justify-center transition-all active:scale-90 ${isFollowing ? (navigationStyle ? 'bg-blue-600/95 text-white border-blue-400' : 'bg-green-600/95 text-white border-white/20') : 'bg-white/95 text-blue-600 border-blue-500'}`}
                        style={{ width: '42px', height: '42px' }}
                    >
                        <span className="material-symbols-outlined text-2xl font-bold">near_me</span>
                    </button>
                </div>
            </MapControl>
        </Map>
    );
};

// FALLBACK hardcoded de las keys de Google Maps. Mismo patron que
// supabase.js. Tenemos DOS keys porque la restriccion de GCP no
// puede ser cruzada:
//   - WEB: restriccion 'Sitios web' a higoapp.com/*, www.higoapp.com/*.
//     Otros origins reciben RefererNotAllowedMapError.
//   - ANDROID: restriccion 'Ninguno' (Maps JS API desde la webview
//     Capacitor no lleva headers X-Android-Package/Cert, asi que la
//     restriccion 'Apps para Android' no valida. Sin restriccion de
//     aplicacion las restricciones de API + el quota cap contienen
//     el blast radius — patron estandar para Capacitor).
//
// Detectamos plataforma via window.Capacitor.isNativePlatform() —
// Capacitor expone este global automaticamente en su webview Android/iOS.
// Si VITE_GOOGLE_MAPS_API_KEY esta seteada via CI, gana sobre ambos.
const FALLBACK_MAPS_KEY_WEB     = 'AIzaSyBJ93K-DUeEQ-JVqPoIO1cw_ZUzOJORmJI';
const FALLBACK_MAPS_KEY_ANDROID = 'AIzaSyCA3knfvjFKZim2yo7VBPufiKo4WE0uiTM';

const isCapacitorNative = () => {
    try {
        return !!(typeof window !== 'undefined'
            && window.Capacitor
            && window.Capacitor.isNativePlatform
            && window.Capacitor.isNativePlatform());
    } catch {
        return false;
    }
};

const getMapsApiKey = () => {
    const fromEnv = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    if (fromEnv) return fromEnv;
    return isCapacitorNative() ? FALLBACK_MAPS_KEY_ANDROID : FALLBACK_MAPS_KEY_WEB;
};

const InteractiveMap = (props) => {
    const [apiKey] = useState(getMapsApiKey());
    if (!apiKey) return <div className="text-white p-4">Loading Map... (Key Missing)</div>;

    return (
        <APIProvider apiKey={apiKey} libraries={['places', 'geometry']}>
            <div className={props.className || "w-full h-full relative"}>
                <MapContent {...props} />

                {/* Pin for Selection (Center) stays at top level wrapper for simple positioning */}
                {props.showPin && (
                    <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 -mt-8 z-50 pointer-events-none drop-shadow-2xl animate-bounce">
                        <span className="material-symbols-outlined text-5xl text-violet-600">location_on</span>
                        <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-3 w-3 h-1.5 bg-black/20 rounded-full blur-[1px]"></div>
                    </div>
                )}
            </div>
        </APIProvider>
    );
};

export default InteractiveMap;
