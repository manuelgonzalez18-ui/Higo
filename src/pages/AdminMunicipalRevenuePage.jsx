import React, { useCallback, useEffect, useMemo, useState } from 'react';
import AdminNav from '../components/AdminNav';
import { useAdminContext } from '../contexts/AdminContext';
import { supabase } from '../services/supabase';
import { listDrivers } from '../services/adminApi';

const currency = (value) => 'US$' + Number(value || 0).toLocaleString('es-VE', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
});

const csvSafe = (value) => {
    let raw = String(value ?? '');
    if (/^[\s]*[=+@-]/.test(raw)) raw = "'" + raw;
    return '"' + raw.replace(/"/g, '""') + '"';
};

export default function AdminMunicipalRevenuePage() {
    const context = useAdminContext();
    const canAssign = Boolean(context?.permissions?.manage_memberships);
    const canAdd = Boolean(context?.permissions?.manage_zones);
    const canReviewApplications = Boolean(context?.permissions?.manage_drivers);
    const canReviewStores = Boolean(context?.permissions?.manage_shop);
    const [days, setDays] = useState(30);
    const [report, setReport] = useState(null);
    const [operations, setOperations] = useState(null);
    const [municipalityFilter, setMunicipalityFilter] = useState('all');
    const [zones, setZones] = useState([]);
    const [zoneSelections, setZoneSelections] = useState({});
    const [zoneNote, setZoneNote] = useState('');
    const [zoneBusy, setZoneBusy] = useState(null);
    const [unassignedApps, setUnassignedApps] = useState([]);
    const [unassignedStores, setUnassignedStores] = useState([]);
    const [auditChoice, setAuditChoice] = useState({});
    const [auditNote, setAuditNote] = useState('');
    const [auditBusy, setAuditBusy] = useState(null);
    const [municipalities, setMunicipalities] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const [drivers, setDrivers] = useState([]);
    const [assigned, setAssigned] = useState({});
    const [selected, setSelected] = useState({});
    const [busyDriver, setBusyDriver] = useState(null);
    const [create, setCreate] = useState({ code: '', name: '', state: '' });
    const [creating, setCreating] = useState(false);
    const [notice, setNotice] = useState('');

    const refresh = useCallback(async () => {
        setLoading(true);
        setError('');
        const [result, catalog, ops, zoneResult, appResult, storeResult] = await Promise.all([
            supabase.rpc('admin_municipal_membership_revenue', { p_days: days }),
            supabase.from('higo_municipalities').select('id, code, name, state, active').order('state').order('name'),
            supabase.rpc('admin_municipal_operational_kpis', { p_days: days }),
            canAdd ? supabase.from('coverage_zones')
                .select('id, name, radius_km, active, reporting_municipality_id, reporting_verified')
                .order('name') : Promise.resolve({ data: [], error: null }),
            canReviewApplications ? supabase.from('driver_applications')
                .select('id, application_code, city, created_at, status')
                .is('reporting_municipality_id', null).order('created_at', { ascending: false })
                .limit(20) : Promise.resolve({ data: [], error: null }),
            canReviewStores ? supabase.from('stores')
                .select('id, name, address, created_at')
                .is('reporting_municipality_id', null).order('created_at', { ascending: false })
                .limit(20) : Promise.resolve({ data: [], error: null }),
        ]);
        if (result.error || catalog.error || ops.error) {
            setError('No se pudo consultar la analítica municipal. Verifica que ambas migraciones estén aplicadas.');
        } else {
            setReport(result.data);
            setOperations(ops.data);
            setMunicipalities(catalog.data || []);
            if (!zoneResult.error) setZones(zoneResult.data || []);
            if (!appResult.error) setUnassignedApps(appResult.data || []);
            if (!storeResult.error) setUnassignedStores(storeResult.data || []);
        }
        setLoading(false);
    }, [days, canAdd, canReviewApplications, canReviewStores]);

    useEffect(() => { refresh(); }, [refresh]);

    useEffect(() => {
        if (!canAssign) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const results = await listDrivers({ query: search, state: 'all', limit: 30 });
                const rows = results || [];
                if (!rows.length) {
                    if (!cancelled) { setDrivers([]); setAssigned({}); setSelected({}); }
                    return;
                }
                const ids = rows.map(d => d.id);
                const { data, error: err } = await supabase.from('driver_operating_municipalities')
                    .select('driver_id, municipality_id')
                    .in('driver_id', ids);
                if (err) throw err;
                if (cancelled) return;
                setDrivers(rows);
                const map = Object.fromEntries((data || []).map(a => [a.driver_id, String(a.municipality_id)]));
                setAssigned(map);
                setSelected(map);
            } catch {
                if (!cancelled) setError('No se pudieron cargar las asignaciones de municipios de los conductores.');
            }
        }, 350);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [search, canAssign]);

    const rows = useMemo(() => report?.rows || [], [report]);
    const operationalRows = useMemo(() => operations?.rows || [], [operations]);
    const visible = useCallback((id) => municipalityFilter === 'all'
        || (municipalityFilter === 'unknown' && id == null)
        || (id != null && String(id) === municipalityFilter), [municipalityFilter]);
    const visibleMembershipRows = useMemo(() =>
        rows.filter(row => visible(row.municipality_id)), [rows, visible]);
    const visibleOperationalRows = useMemo(() =>
        operationalRows.filter(row => visible(row.municipality_id)), [operationalRows, visible]);
    const opsTotals = useMemo(() => visibleOperationalRows.reduce((acc, r) => {
        for (const field of [
            'drivers_registered', 'drivers_moto', 'drivers_car', 'drivers_van',
            'drivers_online', 'drivers_with_membership',
            'driver_applications', 'rides_requested', 'rides_accepted',
            'rides_completed', 'rides_cancelled', 'passengers_with_requests',
            'deliveries_requested', 'deliveries_completed', 'deliveries_cancelled',
            'shop_orders', 'shop_orders_completed', 'stores_registered'
        ]) acc[field] = (acc[field] || 0) + Number(r[field] || 0);
        return acc;
    }, {}), [visibleOperationalRows]);
    const totals = useMemo(() => visibleMembershipRows.reduce((acc, row) => {
        acc.verified += Number(row.bank_validated_usd || 0);
        acc.manual += Number(row.admin_unreconciled_usd || 0);
        acc.review += Number(row.needs_review_payments || 0);
        acc.unassigned += row.municipality_id == null ? Number(row.memberships || 0) : 0;
        return acc;
    }, { verified: 0, manual: 0, review: 0, unassigned: 0 }), [visibleMembershipRows]);

    const saveAssignment = async (driverId) => {
        if (!selected[driverId] || !canAssign) return;
        setBusyDriver(driverId);
        setNotice('');
        const { error: err } = await supabase.rpc('admin_assign_driver_municipality', {
            p_driver_id: driverId,
            p_municipality_id: Number(selected[driverId]),
        });
        setBusyDriver(null);
        if (err) { setError('No se pudo asignar el municipio al conductor.'); return; }
        setAssigned(prev => ({ ...prev, [driverId]: selected[driverId] }));
        setNotice('Municipio guardado. Solo las nuevas membresías usarán esta asignación.');
    };

    const addMunicipality = async (event) => {
        event.preventDefault();
        setCreating(true);
        setError('');
        const { error: err } = await supabase.rpc('admin_create_higo_municipality', {
            p_code: create.code.trim(), p_name: create.name.trim(), p_state: create.state.trim(),
        });
        setCreating(false);
        if (err) { setError('No se pudo crear el municipio. Revisa el código o si ya existe.'); return; }
        setCreate({ code: '', name: '', state: '' });
        setNotice('Municipio creado. Ya puedes asignar conductores.');
        refresh();
    };

    const verifyZone = async (zone) => {
        const municipalityId = Number(zoneSelections[zone.id]);
        if (!canAdd || !municipalityId || zoneBusy || zoneNote.trim().length < 20) {
            setError('Selecciona un municipio y documenta cómo verificaste el límite territorial.');
            return;
        }
        const confirmed = window.confirm(
            '¿Comprobaste que TODO el círculo de esta zona de cobertura está dentro del municipio seleccionado? ' +
            'Una zona de operación no equivale automáticamente a su límite político. No continuar si hay dudas.'
        );
        if (!confirmed) return;
        setZoneBusy(zone.id); setError(''); setNotice('');
        const { error: err } = await supabase.rpc('admin_verify_zone_municipality', {
            p_zone_id: Number(zone.id),
            p_municipality_id: municipalityId,
            p_verification_note: zoneNote.trim(),
        });
        setZoneBusy(null);
        if (err) { setError('No se pudo verificar la asociación territorial: ' + err.message); return; }
        setZoneNote('');
        setNotice('Zona asociada y auditada para futuras solicitudes. Los servicios anteriores siguen sin asignar.');
        refresh();
    };

    const assignVerifiedEntity = async (type, id) => {
        const key = type + ':' + id;
        const municipalityId = Number(auditChoice[key]);
        if (!municipalityId || auditNote.trim().length < 12 || auditBusy) {
            setError('Selecciona el municipio y anota cómo verificaste la ubicación (mínimo 12 caracteres).');
            return;
        }
        if (!window.confirm('¿Verificaste la localidad de este registro con información confiable? ' +
            'No basta con suponerlo a partir del nombre de la ciudad.')) return;
        setAuditBusy(key);
        setError('');
        setNotice('');
        const isApp = type === 'application';
        const { error: err } = await supabase.rpc(
            isApp ? 'admin_assign_application_reporting_municipality' :
                'admin_assign_store_reporting_municipality',
            isApp ? {
                p_application_id: id, p_municipality_id: municipalityId,
                p_reason: auditNote.trim(),
            } : {
                p_store_id: id, p_municipality_id: municipalityId,
                p_reason: auditNote.trim(),
            },
        );
        setAuditBusy(null);
        if (err) { setError(err.message || 'No se pudo verificar el municipio.'); return; }
        setAuditNote('');
        setNotice('Ubicación confirmada con auditoría. No se modificaron los servicios históricos.');
        refresh();
    };

    const exportCsv = () => {
        const header = ['Municipio', 'Conductores registrados', 'Motos', 'Carros', 'Camionetas',
            'Conductores online', 'Con membresía vigente',
            'Solicitudes de drivers', 'Usuarios que solicitaron viajes', 'Viajes solicitados',
            'Viajes aceptados', 'Viajes completados', 'Viajes cancelados',
            'Envíos solicitados', 'Envíos completados', 'Envíos cancelados',
            'Pedidos Shop', 'Tiendas registradas', 'Membresías registradas',
            'USD Banesco validado', 'Pagos bancarios validados',
            'USD administrativo por conciliar', 'Revisiones', 'Cortesías'];
        const byMunicipality = new Map(visibleMembershipRows.map(r => [r.municipality_id ?? 'unknown', r]));
        const values = visibleOperationalRows.map(r => {
            const m = byMunicipality.get(r.municipality_id ?? 'unknown') || {};
            return [
                r.municipality, r.drivers_registered, r.drivers_moto, r.drivers_car, r.drivers_van,
                r.drivers_online, r.drivers_with_membership,
                r.driver_applications, r.passengers_with_requests, r.rides_requested,
                r.rides_accepted, r.rides_completed, r.rides_cancelled,
                r.deliveries_requested, r.deliveries_completed, r.deliveries_cancelled,
                r.shop_orders, r.stores_registered, m.memberships || 0,
                m.bank_validated_usd || 0, m.bank_validated_payments || 0,
                m.admin_unreconciled_usd || 0, m.needs_review_payments || 0,
                m.courtesy_memberships || 0,
            ];
        });
        const content = '\uFEFF' + [header, ...values].map(row => row.map(csvSafe).join(',')).join('\r\n');
        const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `higo_analitica_municipal_${days}dias.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="min-h-screen bg-[#0F1014] p-4 md:p-8 text-white">
            <AdminNav />
            <header className="flex flex-wrap justify-between items-start gap-4 mb-6">
                <div>
                    <h1 className="text-2xl font-black">Analítica municipal de Higo</h1>
                    <p className="text-sm text-gray-400 mt-1">
                        Conductores, usuarios activos, viajes, envíos, comercio y membresías por municipio.
                    </p>
                </div>
                <div className="flex gap-2 items-center flex-wrap">
                    {[7, 30, 90, 365].map(n => (
                        <button key={n} onClick={() => setDays(n)} type="button"
                            className={`rounded-xl px-3 py-2 text-sm font-bold ${days === n ? 'bg-violet-600' : 'bg-[#1A1F2E] text-gray-300'}`}>
                            {n}d
                        </button>
                    ))}
                    <select aria-label="Filtrar por municipio" value={municipalityFilter}
                        onChange={e => setMunicipalityFilter(e.target.value)}
                        className="bg-[#1A1F2E] border border-white/10 rounded-xl px-3 py-2 text-sm">
                        <option value="all">Todos los municipios</option>
                        {municipalities.map(m => <option key={m.id} value={String(m.id)}>
                            {m.state} · {m.name}
                        </option>)}
                        <option value="unknown">Sin asignar</option>
                    </select>
                    <button type="button" onClick={exportCsv} disabled={!operationalRows.length}
                        className="rounded-xl px-3 py-2 bg-cyan-600 text-sm font-bold disabled:opacity-40">
                        Exportar CSV
                    </button>
                </div>
            </header>

            {error && <div role="alert" className="p-4 mb-4 rounded-xl bg-red-500/10 text-red-300">{error}</div>}
            {notice && <div role="status" className="p-4 mb-4 rounded-xl bg-cyan-500/10 text-cyan-200">{notice}</div>}

            <div className="p-4 mb-6 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-100 text-sm">
                La atribución territorial de nuevos viajes y envíos se realiza por el origen únicamente cuando
                coincide con una sola zona geográfica cuya pertenencia al municipio haya sido verificada.
                El resto figura como «Sin asignar». No se reubican datos históricos. Las personas usuarias se
                cuentan por solicitudes realizadas, no por domicilio declarado. Los ingresos de membresías
                se muestran separados del volumen de viajes y de los pedidos de comercio.
            </div>

            {loading ? <p className="py-10 text-gray-400">Consultando movimientos...</p> : (
                <>
                    <section className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-5 mb-7">
                        <h2 className="font-black mb-1">Operación y adopción</h2>
                        <p className="text-xs text-gray-500 mb-4">Conductores y tiendas: situación actual. Viajes, solicitudes,
                            envíos y pedidos: creados en los últimos {days} días, según su estado más reciente.</p>
                        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mb-5">
                            {[
                                ['Conductores registrados', opsTotals.drivers_registered],
                                ['Motos registradas', opsTotals.drivers_moto],
                                ['Carros registrados', opsTotals.drivers_car],
                                ['Camionetas registradas', opsTotals.drivers_van],
                                ['Conductores online', opsTotals.drivers_online],
                                ['Membresías vigentes (drivers)', opsTotals.drivers_with_membership],
                                ['Solicitudes de drivers', opsTotals.driver_applications],
                                ['Usuarios con solicitudes de viaje', opsTotals.passengers_with_requests],
                                ['Viajes solicitados', opsTotals.rides_requested],
                                ['Viajes aceptados', opsTotals.rides_accepted],
                                ['Viajes completados', opsTotals.rides_completed],
                                ['Viajes cancelados', opsTotals.rides_cancelled],
                                ['Envíos solicitados', opsTotals.deliveries_requested],
                                ['Envíos completados', opsTotals.deliveries_completed],
                                ['Envíos cancelados', opsTotals.deliveries_cancelled],
                                ['Pedidos Higo Shop', opsTotals.shop_orders],
                                ['Tiendas registradas', opsTotals.stores_registered],
                            ].map(([label, count]) => (
                                <div key={label} className="bg-[#0F1014] border border-white/10 rounded-xl p-3">
                                    <p className="text-xs text-gray-400 min-h-[34px]">{label}</p>
                                    <p className="text-xl font-black">{count || 0}</p>
                                </div>
                            ))}
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[1050px] text-sm">
                                <thead className="text-gray-400">
                                    <tr>{['Municipio','Drivers','Motos','Carros','Camionetas','Online','Membresías vigentes',
                                        'Solicitudes drivers','Usuarios con viajes','Viajes pedidos','Completados','Cancelados',
                                        'Envíos pedidos','Entregados','Pedidos Shop','Tiendas'].map(h => (
                                        <th key={h} className="text-left p-2">{h}</th>
                                    ))}</tr>
                                </thead>
                                <tbody>
                                    {visibleOperationalRows.map(r => (
                                        <tr key={r.municipality_id ?? 'unknown'} className="border-t border-white/10">
                                            <td className="p-2 font-bold">{r.municipality}</td>
                                            {[
                                                'drivers_registered','drivers_moto','drivers_car','drivers_van','drivers_online','drivers_with_membership',
                                                'driver_applications','passengers_with_requests','rides_requested',
                                                'rides_completed','rides_cancelled','deliveries_requested',
                                                'deliveries_completed','shop_orders','stores_registered',
                                            ].map(field => <td key={field} className="p-2">{r[field] || 0}</td>)}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-xs text-gray-500 mt-3">
                            Los registros sin municipio no se adjudican artificialmente a Brión. 
                            «Usuarios con viajes» cuenta usuarios distintos que solicitaron viajes en cada municipio;
                            una persona puede aparecer en más de uno. Los pedidos de Shop se asignan al municipio de la tienda.
                        </p>
                    </section>

                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
                        {[
                            ['Banesco validado', currency(totals.verified)],
                            ['Administrativo por conciliar', currency(totals.manual)],
                            ['Requieren revisión', totals.review],
                            ['Membresías sin municipio', totals.unassigned],
                        ].map(([label, value]) => (
                            <div key={label} className="bg-[#1A1F2E] border border-white/10 rounded-2xl p-4">
                                <p className="text-xs text-gray-400">{label}</p>
                                <p className="text-xl font-black mt-1">{value}</p>
                            </div>
                        ))}
                    </div>
                    <section className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-4 mb-7 overflow-x-auto">
                        <h2 className="font-black mb-3">Membresías por municipio (solo ingresos de Higo)</h2>
                        <table className="w-full min-w-[780px] text-sm">
                            <thead className="text-gray-400">
                                <tr>{['Municipio', 'Pagos / membresías', 'Banesco validado (USD)', 'Administrativo sin conciliar (USD)', 'Revisión', 'Cortesías'].map(h => (
                                    <th key={h} className="text-left px-3 py-2">{h}</th>
                                ))}</tr>
                            </thead>
                            <tbody>
                                {visibleMembershipRows.map(row => (
                                    <tr key={row.municipality_id ?? 'unassigned'} className="border-t border-white/10">
                                        <td className="px-3 py-3 font-bold">{row.municipality}</td>
                                        <td className="px-3 py-3">{row.memberships}</td>
                                        <td className="px-3 py-3 text-emerald-300">{currency(row.bank_validated_usd)}</td>
                                        <td className="px-3 py-3 text-amber-300">{currency(row.admin_unreconciled_usd)}</td>
                                        <td className="px-3 py-3">{row.needs_review_payments}</td>
                                        <td className="px-3 py-3">{row.courtesy_memberships}</td>
                                    </tr>
                                ))}
                                {!visibleMembershipRows.length && <tr><td colSpan={6} className="p-6 text-center text-gray-500">
                                    No hay membresías registradas en el período seleccionado.
                                </td></tr>}
                            </tbody>
                        </table>
                    </section>
                </>
            )}

            {canAssign && (
                <section className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-5 mb-6">
                    <h2 className="text-lg font-black">Asignar municipio operativo a conductores</h2>
                    <p className="text-xs text-gray-400 mt-1 mb-3">
                        Se aplicará a las nuevas membresías. No modificará ingresos anteriores.
                    </p>
                    <input aria-label="Buscar conductor" value={search} onChange={e => setSearch(e.target.value)}
                        placeholder="Buscar conductor..." className="w-full md:max-w-md bg-[#0F1014] border border-white/10 rounded-xl px-4 py-3 mb-3 text-sm"/>
                    <div className="space-y-2">
                        {drivers.map(driver => (
                            <div key={driver.id} className="flex gap-3 flex-wrap items-center justify-between bg-[#0F1014] p-3 rounded-xl">
                                <div>
                                    <p className="text-sm font-bold">{driver.full_name || 'Conductor'}</p>
                                    <p className="text-xs text-gray-500">{driver.vehicle_type || 'Vehículo sin clasificar'}</p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <select aria-label={`Municipio de ${driver.full_name || 'conductor'}`}
                                        className="bg-[#1A1F2E] border border-white/10 rounded-lg px-3 py-2 text-sm"
                                        value={selected[driver.id] || ''}
                                        onChange={e => setSelected(prev => ({ ...prev, [driver.id]: e.target.value }))}>
                                        <option value="">Sin asignar</option>
                                        {municipalities.filter(m => m.active).map(m => (
                                            <option key={m.id} value={m.id}>{m.state} · {m.name}</option>
                                        ))}
                                    </select>
                                    <button type="button" disabled={!selected[driver.id] ||
                                            selected[driver.id] === assigned[driver.id] || busyDriver === driver.id}
                                        onClick={() => saveAssignment(driver.id)}
                                        className="bg-violet-600 rounded-lg px-3 py-2 text-sm font-bold disabled:opacity-40">
                                        Guardar
                                    </button>
                                </div>
                            </div>
                        ))}
                        {!drivers.length && <p className="text-xs text-gray-500">No hay conductores que coincidan con la búsqueda.</p>}
                    </div>
                </section>
            )}

            {(canReviewApplications || canReviewStores) && (
                <details className="bg-[#1A1F2E] border border-white/10 rounded-2xl p-5 mb-6">
                    <summary className="font-black cursor-pointer">Revisión de solicitudes y tiendas sin municipio</summary>
                    <p className="text-xs text-gray-400 my-3">
                        Solo se atribuyen registros tras una verificación administrativa.
                        No se deduce automáticamente el municipio de un texto libre como «Higuerote».
                        Los datos históricos de viajes o pedidos permanecen intactos.
                    </p>
                    <textarea rows={2} value={auditNote}
                        onChange={e => setAuditNote(e.target.value)}
                        placeholder="Fuente y justificación de la verificación territorial"
                        className="w-full bg-[#0F1014] border border-white/10 rounded-xl p-3 text-sm mb-3"/>
                    {[
                        ...(canReviewApplications ? unassignedApps.map(a => ({
                            type: 'application', id: a.id,
                            label: 'Solicitud ' + (a.application_code || 'sin código') + ' · ' +
                                (a.city || 'Ciudad no informada'),
                        })) : []),
                        ...(canReviewStores ? unassignedStores.map(store => ({
                            type: 'store', id: store.id,
                            label: 'Tienda ' + store.name + ' · ' + (store.address || 'Sin dirección'),
                        })) : []),
                    ].map(item => {
                        const key = item.type + ':' + item.id;
                        return (
                            <div key={key} className="flex flex-wrap items-center justify-between gap-2 py-2 border-t border-white/10">
                                <p className="text-xs text-gray-300">{item.label}</p>
                                <div className="flex gap-2">
                                    <select aria-label={'Municipio para ' + item.label}
                                        value={auditChoice[key] || ''}
                                        onChange={e => setAuditChoice(prev => ({ ...prev, [key]: e.target.value }))}
                                        className="bg-[#0F1014] border border-white/10 rounded-lg px-2 py-1 text-xs">
                                        <option value="">Municipio</option>
                                        {municipalities.map(m => <option key={m.id} value={String(m.id)}>
                                            {m.state} · {m.name}
                                        </option>)}
                                    </select>
                                    <button type="button" onClick={() => assignVerifiedEntity(item.type, item.id)}
                                        disabled={!auditChoice[key] || auditNote.trim().length < 12 || !!auditBusy}
                                        className="bg-violet-600 rounded-lg px-3 py-1 text-xs disabled:opacity-40">
                                        Confirmar
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                    {!unassignedApps.length && !unassignedStores.length && (
                        <p className="text-xs text-gray-500">No se encontraron solicitudes o tiendas por revisar.</p>
                    )}
                </details>
            )}

            {canAdd && zones.length > 0 && (
                <section className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-5 mb-6 space-y-4">
                    <h2 className="font-black">Verificación de zonas para métricas territoriales</h2>
                    <p className="text-xs text-amber-200">
                        Una zona de cobertura no es un límite municipal. En especial, NO asignes
                        automáticamente a Brión toda la zona de Higuerote de 50 km: podría cubrir
                        municipios vecinos. Solo habilita una zona después de confirmar que su círculo
                        está completamente dentro del municipio con evidencia geográfica adecuada.
                    </p>
                    {zones.map(zone => (
                        <div key={zone.id} className="border-t border-white/10 pt-3 space-y-2">
                            <p className="text-sm font-bold">{zone.name} · radio {zone.radius_km} km
                                {' '}· {zone.reporting_verified ? 'Verificada' : 'Sin verificar'}
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <select aria-label={`Municipio para zona ${zone.name}`}
                                    value={zoneSelections[zone.id] || ''}
                                    onChange={e => setZoneSelections(prev => ({ ...prev, [zone.id]: e.target.value }))}
                                    className="bg-[#0F1014] border border-white/10 rounded-xl px-3 py-2 text-sm">
                                    <option value="">Seleccionar municipio</option>
                                    {municipalities.map(m => <option key={m.id} value={String(m.id)}>
                                        {m.state} · {m.name}
                                    </option>)}
                                </select>
                                <button type="button"
                                    disabled={!!zoneBusy || !zoneSelections[zone.id] || zoneNote.trim().length < 20}
                                    onClick={() => verifyZone(zone)}
                                    className="bg-amber-700 px-3 py-2 rounded-xl text-xs font-bold disabled:opacity-40">
                                    Confirmar verificación
                                </button>
                            </div>
                        </div>
                    ))}
                    <textarea rows={2} value={zoneNote}
                        onChange={e => setZoneNote(e.target.value)}
                        placeholder="Evidencia de la revisión de límites políticos, fuente y fecha (mínimo 20 caracteres)"
                        className="w-full bg-[#0F1014] border border-white/10 rounded-xl p-3 text-sm" />
                </section>
            )}

            {canAdd && (
                <form onSubmit={addMunicipality} className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-5 space-y-3">
                    <h2 className="font-black">Añadir un municipio para la expansión</h2>
                    <div className="grid md:grid-cols-3 gap-2">
                        <input required placeholder="Código (ej. VE-MIR-PLAZA)" aria-label="Código del municipio"
                            value={create.code} onChange={e => setCreate({ ...create, code: e.target.value })}
                            className="bg-[#0F1014] border border-white/10 rounded-lg px-3 py-2 text-sm"/>
                        <input required placeholder="Municipio" aria-label="Nombre del municipio"
                            value={create.name} onChange={e => setCreate({ ...create, name: e.target.value })}
                            className="bg-[#0F1014] border border-white/10 rounded-lg px-3 py-2 text-sm"/>
                        <input required placeholder="Estado" aria-label="Estado"
                            value={create.state} onChange={e => setCreate({ ...create, state: e.target.value })}
                            className="bg-[#0F1014] border border-white/10 rounded-lg px-3 py-2 text-sm"/>
                    </div>
                    <button type="submit" disabled={creating} className="bg-teal-600 px-4 py-2 rounded-lg font-bold disabled:opacity-50">
                        Añadir municipio
                    </button>
                </form>
            )}
        </div>
    );
}
