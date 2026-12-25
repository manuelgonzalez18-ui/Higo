export const kinds = { wash: 'Autolavado', oil: 'Lubricantes', tyre: 'Cauchera', shop: 'Comercio', event: 'Evento' };
export const vehicles = { moto: 'Moto', standard: 'Carro', van: 'Camioneta' };
export const money = cents => '$' + (cents / 100).toFixed(2).replace('.', ',');
export const local = iso => new Date(iso).toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Caracas' });
export const day = iso => iso.split('-').reverse().join('/');
export function cents(value) {
    const text = String(value).trim().replace(',', '.');
    if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new Error('Usa un monto en dólares con hasta dos decimales.');
    const [whole, fraction = ''] = text.split('.');
    const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (result > 100000000) throw new Error('El monto supera el límite permitido.');
    return result;
}

export function normalizeOffer(form) {
    const {kind, title, venue, starts, ends, reason} = form;
    const event = kind === 'event';
    if (!form.vehicles.length) throw new Error('Selecciona al menos un vehículo.');
    if (ends < starts) throw new Error('La fecha final debe ser igual o posterior a la de inicio.');
    const car = event ? 0 : cents(form.car || form.moto);
    const moto = event ? 0 : cents(form.moto || form.car);
    const limit = !event && form.funding === 'higo' ? cents(form.limit) : 0;
    if (!event && form.funding === 'higo' && !limit) throw new Error('Indica el tope de la campaña.');
    return { title, venue, kind, starts, ends, reason, offer: form.offer || null, vehicles: form.vehicles,
        capacity: Number(form.capacity), rate: event ? 100 : Number(form.rate), car, moto,
        min_trips: event ? Number(form.min_trips) : 5, active: form.active === 'on', campaign_limit: limit };
}

// The database rechecks eligibility, prices and caps atomically.
export function unavailable(o, profile, now) {
    if (o.current) return '';
    if (!profile.eligible) return 'Se requiere una membresía vigente';
    if (!o.vehicles.includes(profile.vehicle)) return 'No aplica a tu vehículo';
    if (o.last && o.kind === 'event') return 'Entrada retirada';
    if (o.last && Date.parse(o.last) + 30 * 86400000 > now) return 'Disponible en 30 días desde el último canje';
    if (o.remaining <= 0) return 'Cupos agotados';
    if (o.kind === 'event' && !profile.paid) return 'Se requiere un plan pagado';
    if (o.kind === 'event' && profile.trips < o.min_trips) return 'Faltan viajes para participar';
    return '';
}
export function reasonFor(error) {
    const labels = {
        club_timeout: 'El servidor no respondió a tiempo. Consulta el estado antes de repetir la operación.',
        club_driver_required: 'Ingresa con una cuenta de conductor habilitada.',
        club_access_denied: 'Tu cuenta no tiene acceso al club.',
        club_operator_required: 'Se necesita una cuenta verificada y autorizada por el comercio.',
        admin_permission_denied: 'Necesitas permiso de administración de promociones.',
        admin_mfa_required: 'Completa la verificación en dos pasos en el panel.'
    };
    if (labels[error.message]) return labels[error.message];
    if (error.code === '23505') return 'Ya existe un registro con esos datos.';
    if (error.code === 'PGRST202') return 'El club aún no está instalado en este entorno.';
    if (error.code === 'P0001' || error.club) return error.message;
    return 'No se pudo verificar la operación. Actualiza antes de volver a intentarlo.';
}
