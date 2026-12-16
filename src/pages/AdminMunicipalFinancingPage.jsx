import React, { useCallback, useEffect, useMemo, useState } from 'react';
import AdminNav from '../components/AdminNav';
import { useAdminContext } from '../contexts/AdminContext';
import { supabase } from '../services/supabase';

const inputStyle = 'w-full bg-[#0F1014] border border-white/10 rounded-xl px-3 py-2.5 text-sm text-white';
const money = v => 'US$' + Number(v || 0).toLocaleString('es-VE', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const TYPES = [
    ['capital_contribution', 'Aporte de capital del socio'],
    ['launch_expense', 'Gasto de lanzamiento y marketing'],
    ['operating_expense', 'Gasto operativo local'],
    ['central_cost_allocation', 'Costo central asignado'],
    ['tax_payment', 'Impuesto pagado'],
    ['expense_refund', 'Reembolso de gasto recibido'],
    ['capital_recovered', 'Capital devuelto al socio'],
    ['partner_return_paid', 'Rendimiento pagado al socio'],
];
const titleKind = kind => TYPES.find(([id]) => id === kind)?.[1] || kind;
const dateISO = () => new Date().toISOString().slice(0, 10);
const csvCell = v => {
    const value = String(v ?? '');
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replace(/"/g, '""') + '"';
};

const Card = ({ label, value, detail }) => (
    <div className="bg-[#1A1F2E] border border-white/10 rounded-2xl p-4">
        <p className="text-xs text-gray-400">{label}</p>
        <p className="text-xl font-black mt-1">{value}</p>
        {detail && <p className="text-xs text-gray-500 mt-2">{detail}</p>}
    </div>
);

export default function AdminMunicipalFinancingPage() {
    const ctx = useAdminContext();
    const canWrite = Boolean(ctx?.permissions?.manage_memberships);
    const [municipalities, setMunicipalities] = useState([]);
    const [projects, setProjects] = useState([]);
    const [entries, setEntries] = useState([]);
    const [selectedProject, setSelectedProject] = useState('');
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [userId, setUserId] = useState(null);
    const [contractInput, setContractInput] = useState('');
    const [projectForm, setProjectForm] = useState({
        municipality_id: '', name: '', partner_label: 'Socio estratégico', contract_reference: '',
    });
    const [entryForm, setEntryForm] = useState({
        kind: 'capital_contribution',
        occurred_on: dateISO(), amount: '', currency: 'USD',
        document_reference: '', description: '',
        bcv_rate: '', fx_rate_date: dateISO(), fx_source: 'BCV',
    });

    const refresh = useCallback(async () => {
        setLoading(true);
        setError('');
        const [overview, catalog] = await Promise.all([
            supabase.rpc('admin_municipal_finance_overview', {
                p_project_id: selectedProject || null,
            }),
            supabase.from('higo_municipalities')
                .select('id, code, name, state, active')
                .eq('active', true).order('state').order('name'),
        ]);
        if (overview.error || catalog.error) {
            setError('No se pudo consultar el libro territorial. Verifica que ambas migraciones estén desplegadas.');
        } else {
            setProjects(overview.data?.projects || []);
            setEntries(overview.data?.entries || []);
            setMunicipalities(catalog.data || []);
        }
        setLoading(false);
    }, [selectedProject]);

    useEffect(() => { refresh(); }, [refresh]);
    useEffect(() => {
        supabase.auth.getUser().then(({ data }) => setUserId(data?.user?.id || null));
    }, []);

    const current = useMemo(
        () => projects.find(item => item.id === selectedProject),
        [projects, selectedProject],
    );

    const addProject = async event => {
        event.preventDefault();
        if (!canWrite || busy) return;
        setBusy(true); setMessage(''); setError('');
        const { data, error: err } = await supabase.rpc('admin_open_municipal_financing_project', {
            p_municipality_id: Number(projectForm.municipality_id),
            p_name: projectForm.name.trim(),
            p_partner_label: projectForm.partner_label.trim(),
            p_contract_reference: projectForm.contract_reference.trim() || null,
        });
        setBusy(false);
        if (err) { setError(err.message || 'No se pudo registrar el proyecto.'); return; }
        setProjectForm({ municipality_id: '', name: '', partner_label: 'Socio estratégico', contract_reference: '' });
        setMessage('Proyecto creado. Los desembolsos todavía requieren registrar y aprobar sus comprobantes.');
        setSelectedProject(data);
    };

    const attachContract = async event => {
        event.preventDefault();
        if (!canWrite || !selectedProject || busy || current?.contract_reference) return;
        setBusy(true); setError(''); setMessage('');
        const { error: err } = await supabase.rpc('admin_attach_municipal_financing_contract', {
            p_project_id: selectedProject,
            p_contract_reference: contractInput.trim(),
        });
        setBusy(false);
        if (err) { setError(err.message || 'No se pudo registrar el contrato.'); return; }
        setContractInput('');
        setMessage('Referencia del convenio registrada y auditada. Debes conservar la copia firmada.');
        await refresh();
    };

    const addEntry = async event => {
        event.preventDefault();
        if (!canWrite || busy || !selectedProject) return;
        setBusy(true); setMessage(''); setError('');
        const isVES = entryForm.currency === 'VES';
        const { error: err } = await supabase.rpc('admin_register_municipal_finance_entry', {
            p_project_id: selectedProject,
            p_kind: entryForm.kind,
            p_occurred_on: entryForm.occurred_on,
            p_amount: Number(entryForm.amount),
            p_currency: entryForm.currency,
            p_document_reference: entryForm.document_reference.trim(),
            p_description: entryForm.description.trim(),
            p_bcv_rate: isVES ? Number(entryForm.bcv_rate) : null,
            p_fx_rate_date: isVES ? entryForm.fx_rate_date : null,
            p_fx_source: isVES ? entryForm.fx_source.trim() : null,
        });
        setBusy(false);
        if (err) { setError(err.message || 'No se pudo registrar el movimiento.'); return; }
        setEntryForm(prev => ({ ...prev, amount: '', document_reference: '', description: '' }));
        setMessage('Movimiento registrado como pendiente. Otro administrador deberá revisar su comprobante.');
        await refresh();
    };

    const review = async (item, approve) => {
        if (!canWrite || busy) return;
        if (item.entered_by === userId) {
            setError('La persona que registró un movimiento no puede aprobarlo.');
            return;
        }
        let note = '';
        if (approve) {
            if (!window.confirm('¿Confirmas que verificaste el comprobante y la operación real?')) return;
            note = 'Comprobante verificado por administración.';
        } else {
            note = window.prompt('Motivo de rechazo (mínimo 8 caracteres):', '') || '';
            if (note.trim().length < 8) return;
        }
        setBusy(true); setMessage(''); setError('');
        const { error: err } = await supabase.rpc('admin_review_municipal_finance_entry', {
            p_entry_id: item.id, p_approve: approve, p_note: note,
        });
        setBusy(false);
        if (err) { setError(err.message || 'No se pudo revisar el movimiento.'); return; }
        setMessage(approve ? 'Movimiento aprobado con auditoría.' : 'Movimiento rechazado con auditoría.');
        await refresh();
    };

    const exportEntries = () => {
        if (!entries.length || !selectedProject) return;
        const heading = ['Fecha', 'Tipo', 'Moneda', 'Monto original', 'Tasa VES/USD',
            'Equivalente contable USD', 'Referencia', 'Descripción', 'Estado', 'Fecha revisión'];
        const data = entries.map(item => [
            item.occurred_on, titleKind(item.kind), item.currency, item.amount_original,
            item.bcv_rate, item.amount_usd, item.document_reference,
            item.description, item.status, item.reviewed_at,
        ]);
        const content = '\uFEFF' + [heading, ...data]
            .map(row => row.map(csvCell).join(',')).join('\r\n');
        const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'higo_inversion_territorial_' + selectedProject + '.csv';
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <div className="min-h-screen bg-[#0F1014] text-white p-4 md:p-8">
            <AdminNav />
            <header className="mb-6">
                <h1 className="text-2xl font-black">Inversión y gastos por municipio</h1>
                <p className="text-sm text-gray-400 mt-1">
                    Control documental para la fase de inversión, recuperación de capital y rendimiento pactado.
                </p>
            </header>

            <div className="p-4 mb-6 rounded-xl bg-amber-500/10 border border-amber-500/20 text-sm text-amber-100">
                Este módulo no transfiere fondos ni garantiza rendimientos. Los importes se registran a partir de comprobantes
                y requieren la aprobación de otra persona autorizada. No calcula utilidad fiscal, dividendos ni obligaciones
                contractuales. Los ingresos de membresías se consultan por separado en «Ingresos por municipio».
            </div>
            {error && <div role="alert" className="p-4 mb-4 bg-red-500/10 rounded-xl text-red-300">{error}</div>}
            {message && <div role="status" className="p-4 mb-4 bg-teal-500/10 rounded-xl text-teal-200">{message}</div>}

            <section className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-5 mb-6">
                <h2 className="font-bold mb-3">Selecciona un proyecto territorial</h2>
                <select className={inputStyle} value={selectedProject} onChange={e => setSelectedProject(e.target.value)}>
                    <option value="">Seleccionar municipio y etapa de inversión</option>
                    {projects.map(p => <option key={p.id} value={p.id}>{p.municipality} — {p.name}</option>)}
                </select>
                {!projects.length && !loading && <p className="text-sm text-gray-500 mt-3">Todavía no hay proyectos de inversión registrados.</p>}
            </section>

            {current && canWrite && !current.contract_reference && (
                <form onSubmit={attachContract}
                    className="bg-[#1A1F2E] rounded-2xl border border-white/10 p-4 mb-6 space-y-2">
                    <h2 className="font-bold">Registrar convenio firmado</h2>
                    <p className="text-xs text-gray-400">
                        Puedes abrir el proyecto sin acuerdo firmado. Para registrar como aprobados
                        pagos de devolución de capital o rendimiento al socio, primero debes guardar
                        la referencia documental de su convenio. Esta referencia no sustituye el contrato.
                    </p>
                    <input className={inputStyle} required minLength={6}
                        aria-label="Referencia de convenio firmado"
                        placeholder="Código o referencia del convenio firmado"
                        value={contractInput}
                        onChange={e => setContractInput(e.target.value)}/>
                    <button type="submit" disabled={busy || contractInput.trim().length < 6}
                        className="bg-violet-600 px-4 py-2 rounded-xl font-bold disabled:opacity-40">
                        Registrar referencia
                    </button>
                </form>
            )}
            {current?.contract_reference && (
                <p className="text-xs text-teal-200 mb-5">
                    Convenio referenciado: {current.contract_reference}. Comprobar firma y vigencia en archivo privado.
                </p>
            )}

            {current && (
                <>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
                        <Card label="Capital aportado aprobado" value={money(current.capital_usd)} />
                        <Card label="Capital recuperado" value={money(current.capital_recovered_usd)} />
                        <Card label="Capital pendiente" value={money(current.principal_pending_usd)}
                            detail="Diferencia documental; no es deuda exigible ni saldo bancario." />
                        <Card label="Rendimientos realmente pagados" value={money(current.return_paid_usd)} />
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
                        <Card label="Lanzamiento y publicidad" value={money(current.launch_usd)} />
                        <Card label="Operación local" value={money(current.operating_usd)} />
                        <Card label="Costos centrales + impuestos" value={money(Number(current.central_usd || 0) + Number(current.taxes_usd || 0))} />
                        <Card label="Por revisar" value={current.pending_count} />
                    </div>
                    <p className="text-xs text-gray-400 mb-6">
                        Reembolsos documentados: {money(current.refunds_usd)}. Los movimientos VES muestran equivalencia
                        contable en USD según la tasa documentada; no se presume recepción de dólares.
                    </p>
                </>
            )}

            {canWrite && (
                <section className="grid xl:grid-cols-2 gap-5 mb-7">
                    <form onSubmit={addProject} className="bg-[#1A1F2E] border border-white/10 p-5 rounded-2xl space-y-3">
                        <h2 className="font-black">Nuevo proyecto de expansión</h2>
                        <select className={inputStyle} required value={projectForm.municipality_id}
                            onChange={e => setProjectForm({ ...projectForm, municipality_id: e.target.value })}>
                            <option value="">Municipio</option>
                            {municipalities.map(m => <option key={m.id} value={m.id}>{m.state} · {m.name}</option>)}
                        </select>
                        <input className={inputStyle} required minLength={3} placeholder="Nombre del lanzamiento"
                            value={projectForm.name} onChange={e => setProjectForm({ ...projectForm, name: e.target.value })}/>
                        <input className={inputStyle} required minLength={2} placeholder="Socio estratégico"
                            value={projectForm.partner_label}
                            onChange={e => setProjectForm({ ...projectForm, partner_label: e.target.value })}/>
                        <input className={inputStyle} placeholder="Referencia del convenio firmado (si existe)"
                            value={projectForm.contract_reference}
                            onChange={e => setProjectForm({ ...projectForm, contract_reference: e.target.value })}/>
                        <p className="text-xs text-gray-500">
                            No se presupone un monto de inversión ni un porcentaje de retorno.
                        </p>
                        <button disabled={busy || loading} className="bg-violet-600 px-4 py-2 rounded-xl font-bold disabled:opacity-40">
                            Crear proyecto
                        </button>
                    </form>
                    <form onSubmit={addEntry} className="bg-[#1A1F2E] border border-white/10 p-5 rounded-2xl space-y-3">
                        <h2 className="font-black">Registrar movimiento documentado</h2>
                        <select className={inputStyle} value={entryForm.kind}
                            onChange={e => setEntryForm({ ...entryForm, kind: e.target.value })}>
                            {TYPES.map(([key,label]) => <option key={key} value={key}>{label}</option>)}
                        </select>
                        <div className="grid grid-cols-2 gap-2">
                            <input className={inputStyle} aria-label="Fecha del movimiento" type="date" max={dateISO()} required
                                value={entryForm.occurred_on}
                                onChange={e => setEntryForm({ ...entryForm, occurred_on: e.target.value })}/>
                            <select className={inputStyle} aria-label="Moneda" value={entryForm.currency}
                                onChange={e => setEntryForm({ ...entryForm, currency: e.target.value })}>
                                <option value="USD">USD</option><option value="VES">Bolívares (VES)</option>
                            </select>
                        </div>
                        <input className={inputStyle} aria-label="Monto original" required type="number" min="0.01" step="0.01"
                            placeholder="Monto en moneda original"
                            value={entryForm.amount}
                            onChange={e => setEntryForm({ ...entryForm, amount: e.target.value })}/>
                        {entryForm.currency === 'VES' && (
                            <div className="grid md:grid-cols-3 gap-2">
                                <input className={inputStyle} required type="number" min="0.000001" step="0.000001"
                                    placeholder="Bs/USD (BCV)" value={entryForm.bcv_rate}
                                    onChange={e => setEntryForm({ ...entryForm, bcv_rate: e.target.value })}/>
                                <input className={inputStyle} required aria-label="Fecha de la tasa" type="date"
                                    max={entryForm.occurred_on} value={entryForm.fx_rate_date}
                                    onChange={e => setEntryForm({ ...entryForm, fx_rate_date: e.target.value })}/>
                                <input className={inputStyle} required placeholder="Fuente tasa"
                                    value={entryForm.fx_source}
                                    onChange={e => setEntryForm({ ...entryForm, fx_source: e.target.value })}/>
                            </div>
                        )}
                        <input className={inputStyle} required minLength={6}
                            placeholder="Referencia del comprobante / factura"
                            value={entryForm.document_reference}
                            onChange={e => setEntryForm({ ...entryForm, document_reference: e.target.value })}/>
                        <textarea className={inputStyle} required minLength={6}
                            placeholder="Concepto, proveedor y justificación del gasto o aporte"
                            rows={2} value={entryForm.description}
                            onChange={e => setEntryForm({ ...entryForm, description: e.target.value })}/>
                        <button disabled={busy || !selectedProject} className="bg-teal-600 px-4 py-2 rounded-xl font-bold disabled:opacity-40">
                            Registrar como pendiente
                        </button>
                    </form>
                </section>
            )}

            {selectedProject && (
                <section className="bg-[#1A1F2E] border border-white/10 rounded-2xl p-5 overflow-x-auto">
                    <div className="flex justify-between items-center gap-3 mb-3">
                        <h2 className="font-black">Movimientos y revisión</h2>
                        <button type="button" onClick={exportEntries} disabled={!entries.length}
                            className="px-3 py-2 rounded-lg bg-cyan-700 text-xs font-bold disabled:opacity-40">
                            Exportar CSV
                        </button>
                    </div>
                    <table className="w-full min-w-[920px] text-sm">
                        <thead className="text-gray-400">
                            <tr>{['Fecha','Movimiento','Monto original','Base USD','Documento','Estado','Revisión'].map(h =>
                                <th className="px-2 py-3 text-left" key={h}>{h}</th>)}</tr>
                        </thead>
                        <tbody>
                            {entries.map(item => (
                                <tr key={item.id} className="border-t border-white/10">
                                    <td className="px-2 py-3">{item.occurred_on}</td>
                                    <td className="px-2 py-3"><p className="font-bold">{titleKind(item.kind)}</p>
                                        <p className="text-xs text-gray-500">{item.description}</p></td>
                                    <td className="px-2 py-3">{item.currency} {Number(item.amount_original).toLocaleString('es-VE')}</td>
                                    <td className="px-2 py-3">{money(item.amount_usd)}</td>
                                    <td className="px-2 py-3 text-xs">{item.document_reference}</td>
                                    <td className="px-2 py-3">{item.status === 'approved' ? 'Aprobado' :
                                        item.status === 'rejected' ? 'Rechazado' : 'Pendiente'}</td>
                                    <td className="px-2 py-3">
                                        {item.status === 'pending' && canWrite && item.entered_by !== userId ? (
                                            <div className="flex gap-2">
                                                <button type="button" disabled={busy} onClick={() => review(item,true)}
                                                    className="bg-emerald-700 px-2 py-1.5 rounded-lg">Aprobar</button>
                                                <button type="button" disabled={busy} onClick={() => review(item,false)}
                                                    className="bg-red-800 px-2 py-1.5 rounded-lg">Rechazar</button>
                                            </div>
                                        ) : <span className="text-xs text-gray-500">{item.review_note ||
                                            (item.status === 'pending' ? 'Otra persona debe aprobar' : 'Revisado')}</span>}
                                    </td>
                                </tr>
                            ))}
                            {!entries.length && <tr><td colSpan={7} className="text-center text-gray-500 py-8">
                                Sin movimientos para este proyecto.</td></tr>}
                        </tbody>
                    </table>
                    {entries.length >= 250 && <p className="text-xs text-amber-300 mt-3">
                        Mostrando los 250 movimientos recientes. Se requiere paginación para revisar el historial completo.
                    </p>}
                </section>
            )}
        </div>
    );
}
