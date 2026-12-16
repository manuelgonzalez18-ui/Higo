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
    const [days, setDays] = useState(30);
    const [report, setReport] = useState(null);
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
        const [result, catalog] = await Promise.all([
            supabase.rpc('admin_municipal_membership_revenue', { p_days: days }),
            supabase.from('higo_municipalities').select('id, code, name, state, active').order('state').order('name'),
        ]);
        if (result.error || catalog.error) {
            setError('No se pudo consultar el reporte municipal. Verifica que la migración territorial esté aplicada.');
        } else {
            setReport(result.data);
            setMunicipalities(catalog.data || []);
        }
        setLoading(false);
    }, [days]);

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
    const totals = useMemo(() => rows.reduce((acc, row) => {
        acc.verified += Number(row.bank_validated_usd || 0);
        acc.manual += Number(row.admin_unreconciled_usd || 0);
        acc.review += Number(row.needs_review_payments || 0);
        acc.unassigned += row.municipality_id == null ? Number(row.memberships || 0) : 0;
        return acc;
    }, { verified: 0, manual: 0, review: 0, unassigned: 0 }), [rows]);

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

    const exportCsv = () => {
        const header = ['Municipio', 'Membresías registradas', 'Conductores', 'USD Banesco validado',
            'Pagos bancarios validados', 'USD administrativo por conciliar',
            'Registros administrativos', 'Revisiones', 'Cortesías'];
        const values = rows.map(r => [
            r.municipality, r.memberships, r.drivers, r.bank_validated_usd,
            r.bank_validated_payments, r.admin_unreconciled_usd,
            r.admin_unreconciled_payments, r.needs_review_payments, r.courtesy_memberships,
        ]);
        const content = '\uFEFF' + [header, ...values].map(row => row.map(csvSafe).join(',')).join('\r\n');
        const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `higo_membresias_por_municipio_${days}dias.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="min-h-screen bg-[#0F1014] p-4 md:p-8 text-white">
            <AdminNav />
            <header className="flex flex-wrap justify-between items-start gap-4 mb-6">
                <div>
                    <h1 className="text-2xl font-black">Ingresos por municipio</h1>
                    <p className="text-sm text-gray-400 mt-1">
                        Membresías atribuidas al municipio operativo en la fecha de pago.
                    </p>
                </div>
                <div className="flex gap-2 items-center flex-wrap">
                    {[7, 30, 90, 365].map(n => (
                        <button key={n} onClick={() => setDays(n)} type="button"
                            className={`rounded-xl px-3 py-2 text-sm font-bold ${days === n ? 'bg-violet-600' : 'bg-[#1A1F2E] text-gray-300'}`}>
                            {n}d
                        </button>
                    ))}
                    <button type="button" onClick={exportCsv} disabled={!rows.length}
                        className="rounded-xl px-3 py-2 bg-cyan-600 text-sm font-bold disabled:opacity-40">
                        Exportar CSV
                    </button>
                </div>
            </header>

            {error && <div role="alert" className="p-4 mb-4 rounded-xl bg-red-500/10 text-red-300">{error}</div>}
            {notice && <div role="status" className="p-4 mb-4 rounded-xl bg-cyan-500/10 text-cyan-200">{notice}</div>}

            <div className="p-4 mb-6 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-100 text-sm">
                Solo se muestran como validados los cobros con plan en USD y reporte bancario Banesco confirmado.
                Los registros administrativos quedan por conciliar. Los importes históricos inconsistentes y los pagos sin
                municipio se separan: no se atribuyen retroactivamente. Esta pantalla muestra ingresos registrados,
                no utilidad neta ni cantidades pagaderas al inversionista.
            </div>

            {loading ? <p className="py-10 text-gray-400">Consultando movimientos...</p> : (
                <>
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
                        <h2 className="font-black mb-3">Ingresos de membresías por municipio</h2>
                        <table className="w-full min-w-[780px] text-sm">
                            <thead className="text-gray-400">
                                <tr>{['Municipio', 'Pagos / membresías', 'Banesco validado (USD)', 'Administrativo sin conciliar (USD)', 'Revisión', 'Cortesías'].map(h => (
                                    <th key={h} className="text-left px-3 py-2">{h}</th>
                                ))}</tr>
                            </thead>
                            <tbody>
                                {rows.map(row => (
                                    <tr key={row.municipality_id ?? 'unassigned'} className="border-t border-white/10">
                                        <td className="px-3 py-3 font-bold">{row.municipality}</td>
                                        <td className="px-3 py-3">{row.memberships}</td>
                                        <td className="px-3 py-3 text-emerald-300">{currency(row.bank_validated_usd)}</td>
                                        <td className="px-3 py-3 text-amber-300">{currency(row.admin_unreconciled_usd)}</td>
                                        <td className="px-3 py-3">{row.needs_review_payments}</td>
                                        <td className="px-3 py-3">{row.courtesy_memberships}</td>
                                    </tr>
                                ))}
                                {!rows.length && <tr><td colSpan={6} className="p-6 text-center text-gray-500">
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
