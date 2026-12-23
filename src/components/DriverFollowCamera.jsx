import { useEffect, useRef } from 'react';
import { useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import { headingDifference, navigationCameraCenter, navigationHeadingPoint, navigationViewportAnchor, normalizeHeading, projectedNavigationHeading } from '../utils/driverNavigationPreview';

// This controller is mounted INSIDE the Google Map, using that map's context.
// Camera updates and route requests are independent. Projection-based offset
// keeps the actual GPS marker between the HUD and the trip sheet, even when
// their heights change or the map rotates.
export default function DriverFollowCamera({
    following, position, heading, guidance, desiredZoom, revision, onManualInteraction, onScreenHeading
}) {
    const map = useMap();
    const maps = useMapsLibrary('maps');
    const latest = useRef({ following, position, guidance, heading });
    latest.current = { following, position, guidance, heading };
    const scheduleRef = useRef(null);

    useEffect(() => {
        if (!map || !maps?.OverlayView) return;
        const div = map.getDiv();
        const layout = div.closest('[data-driver-navigation-layout]');
        let overlay;
        let frame = null;
        let remaining = 4;
        let disposed = false;
        let projectionReady = false;
        let lastPublishedHeading = null;
        onScreenHeading(null);
        const publishHeading = angle => {
            if (angle === null && lastPublishedHeading === null) return;
            if (angle !== null && lastPublishedHeading !== null && headingDifference(angle, lastPublishedHeading) < 1) return;
            lastPublishedHeading = angle;
            onScreenHeading(angle);
        };
        const toLiteral = value => value?.toJSON?.() ?? null;
        const schedule = (reset = false) => {
            if (disposed) return;
            if (reset) remaining = 4;
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                const state = latest.current;
                if (!state.position) { publishHeading(null); return; }
                const viewport = div.getBoundingClientRect();
                if (!viewport.width || !viewport.height) return;
                // Compute the CSS rotation even while a user explores the map.
                // Project a virtual point ahead of the true GPS position; the
                // map's heading and perspective are already in these pixels.
                let projection = null;
                let projected = null;
                try {
                    projection = projectionReady ? overlay.getProjection() : null;
                    projected = projection?.fromLatLngToContainerPixel(state.position);
                    const ahead = navigationHeadingPoint(state.position, state.heading);
                    publishHeading(ahead ? projectedNavigationHeading(projected,
                        projection?.fromLatLngToContainerPixel(ahead)) : null);
                } catch {
                    // The map may be recreating its projection on a layer change.
                    // The relative GPS/map bearing is the safe visual fallback.
                    publishHeading(null);
                    projection = null;
                    projected = null;
                }
                if (!state.following || remaining <= 0) return;
                const hud = layout?.querySelector('[data-navigation-hud]');
                const sheet = layout?.querySelector('[data-navigation-sheet]');
                const anchor = navigationViewportAnchor(viewport, hud?.getBoundingClientRect(), sheet?.getBoundingClientRect(), state.guidance);
                let anchorGround = null;
                try {
                    anchorGround = toLiteral(projection?.fromContainerPixelToLatLng(new window.google.maps.Point(anchor.x, anchor.y)));
                } catch {
                    // Projection not initialized. Reacquire the actual GPS center.
                }
                const center = navigationCameraCenter({
                    center: toLiteral(map.getCenter()), position: state.position,
                    projected, anchor, anchorGround, width: viewport.width, height: viewport.height
                });
                if (center) {
                    remaining--;
                    map.moveCamera({ center });
                }
            });
        };
        overlay = new maps.OverlayView();
        overlay.onAdd = () => {};
        overlay.onRemove = () => {};
        overlay.draw = () => { projectionReady = true; schedule(); };
        overlay.setMap(map);
        scheduleRef.current = schedule;
        const cameraListeners = ['heading_changed', 'tilt_changed', 'zoom_changed', 'maptypeid_changed']
            .map(event => map.addListener(event, () => schedule(true)));

        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedule(true)) : null;
        for (const element of [div, layout, layout?.querySelector('[data-navigation-hud]'), layout?.querySelector('[data-navigation-sheet]')]) {
            if (element) observer?.observe(element);
        }
        const handleResize = () => schedule(true);
        const handleMultiTouch = event => { if (event.touches.length > 1) onManualInteraction(); };
        const handleWheel = () => onManualInteraction();
        window.addEventListener('resize', handleResize);
        div.addEventListener('touchstart', handleMultiTouch, { passive: true, capture: true });
        div.addEventListener('touchmove', handleMultiTouch, { passive: true, capture: true });
        div.addEventListener('wheel', handleWheel, { passive: true, capture: true });
        schedule(true);
        return () => {
            disposed = true;
            if (frame !== null) cancelAnimationFrame(frame);
            scheduleRef.current = null;
            observer?.disconnect();
            cameraListeners.forEach(listener => listener.remove());
            overlay.setMap(null);
            window.removeEventListener('resize', handleResize);
            div.removeEventListener('touchstart', handleMultiTouch, true);
            div.removeEventListener('touchmove', handleMultiTouch, true);
            div.removeEventListener('wheel', handleWheel, true);
        };
    }, [map, maps, onManualInteraction, onScreenHeading]);

    // Imperative, non-animated camera changes prevent panTo/controlled props
    // from competing with new GPS readings or accumulating camera animations.
    // Apply orientation/zoom once per change; the SDK may clamp tilt on raster.
    useEffect(() => {
        if (!map || !following) return;
        const camera = { heading: normalizeHeading(heading), tilt: guidance ? 55 : 0 };
        if (guidance) camera.zoom = desiredZoom;
        map.moveCamera(camera);
        scheduleRef.current?.(true);
    }, [map, following, heading, guidance, desiredZoom, revision]);

    useEffect(() => {
        scheduleRef.current?.(true);
    }, [following, position?.lat, position?.lng, heading, revision]);

    return null;
}
