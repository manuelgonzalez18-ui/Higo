import car from './navigation-markers/carro.webp?url';
import motorcycle from './navigation-markers/moto.webp?url';
import van from './navigation-markers/camioneta.webp?url';
import { resolveNavigationVehicleKind } from '../utils/vehicleMarkerRotation';

// Original Higo navigation art. All three faces point north at zero degrees.
const navigationMarkers = Object.freeze({ carro: car, moto: motorcycle, camioneta: van });

export const getNavigationVehicleMarker = (type) => {
    const kind = resolveNavigationVehicleKind(type);
    return { kind, src: navigationMarkers[kind] };
};
