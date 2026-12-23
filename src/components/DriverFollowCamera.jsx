import { useEffect, useRef } from 'react';
import { useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import { navigationCameraCenter, navigationViewportAnchor, normalizeHeading } from '../utils/driverNavigationPreview';

// This controller is mounted INSIDE the Google Map, using that map's context.
// Camera updates and route requests are independent. Projection-based offset
// keeps the actual GPS marker between the HUD and the trip sheet, even when
// their heights change or the map rotates.
export default function DriverFollowCamera({
    following, position, heading, guidance, desiredZoom, revision, onManualInteraction
}) {
    const map = useMap();
    const maps = useMapsLibrary('maps');
    const latest = useRef({ following, position, guidance });
    latest.current = { following, position, guidance };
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
        const toLiteral = value => value?.toJSON?.() ?? null;
        const schedule = (reset = false) => {
            if (disposed) return;
            if (reset) remaining = 4;
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                const state = latest.current;
                if (!state.following || !state.position || remaining <= 0) return;
                const viewport = div.getBoundingClientRect();
                if (!viewport.width || !viewport.height) return;
                const hud = layout?.querySelector('[data-navigation-hud]');
                const sheet = layout?.querySelector('[data-navigation-sheet]');
                const anchor = navigationViewportAnchor(viewport, hud?.getBoundingClientRect(), sheet?.getBoundingClientRect(), state.guidance);
                // getProjection is only usable after OverlayView.draw; if not
                // ready yet, acquire the GPS position without an offset.
                const projection = projectionReady ? overlay.getProjection() : null;
                const projected = projection?.fromLatLngToContainerPixel(state.position);
                const anchorGround = toLiteral(projection?.fromContainerPixelToLatLng(new window.google.maps.Point(anchor.x, anchor.y)));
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
            overlay.setMap(null);
            window.removeEventListener('resize', handleResize);
            div.removeEventListener('touchstart', handleMultiTouch, true);
            div.removeEventListener('touchmove', handleMultiTouch, true);
            div.removeEventListener('wheel', handleWheel, true);
        };
    }, [map, maps, onManualInteraction]);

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
        if (following) scheduleRef.current?.(true);
    }, [following, position?.lat, position?.lng, revision]);

    return null;
}
