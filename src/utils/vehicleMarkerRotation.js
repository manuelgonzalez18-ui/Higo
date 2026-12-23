const normalizeHeading = (heading) => {
    const numeric = Number(heading);
    if (!Number.isFinite(numeric)) return 0;
    return (numeric + 360) % 360;
};

// Normalize only the experimental marker category; legacy map selection remains unchanged.
export const resolveNavigationVehicleKind = (type = 'standard') => {
    const normalized = String(type || 'standard').trim().toLowerCase();
    if (['moto', 'motorcycle', 'motorbike', 'mototaxi'].includes(normalized)) return 'moto';
    if (['camioneta', 'van', 'suv', 'pickup', 'truck'].includes(normalized)) return 'camioneta';
    return 'carro';
};

/**
 * The current motorcycle PNG is a side-profile illustration, not a top-down
 * directional asset. Rotating it with the GPS bearing makes it appear fallen
 * over. Cars and vans keep the historical -90° asset correction.
 */
export const resolveVehicleMarkerRotation = ({ heading = 0, type = 'standard', navigationPreview = false } = {}) => {
    // New overhead assets have their front at the top. Keep unwrapped angle
    // from useSmoothHeading so a 359→360 transition does not spin backwards.
    if (navigationPreview) return Number.isFinite(heading) ? heading : 0;
    const normalizedType = String(type || 'standard').trim().toLowerCase();
    if (['moto', 'motorcycle', 'motorbike'].includes(normalizedType)) return 0;
    return normalizeHeading(heading) - 90;
};
