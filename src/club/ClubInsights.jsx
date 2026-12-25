import React, { useCallback, useEffect, useRef, useState } from 'react';
import { day, local, money, reasonFor } from './rules.mjs';

const categories = {discount:'No se respetó el descuento', delivery:'Problema con la entrega o servicio', other:'Otro inconveniente'};
const statuses = {open:'Recibido',in_review:'En revisión',resolved:'Resuelto'};
const offerStates = {active:'Activo',paused:'Inactivo',expired:'Vencido',unavailable:'Sin operador habilitado o municipio inactivo',scheduled:'Programado',sold_out:'Agotado'};
const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function useReport(request, action, payload, enabled=true) {
    const [state, setState] = useState({data:null,error:'',loading:false});
    const generation = useRef(0);
    const params = JSON.stringify(payload);
    const refresh = useCallback(async () => {
        if (!enabled) return;
        const ticket = ++generation.current;
        setState({data:null,error:'',loading:true});
        try {
            const data = await request('insights', {action, ...JSON.parse(params)});
            if (ticket === generation.current) setState({data,error:'',loading:false});
        } catch (e) {
            if (ticket === generation.current) setState({data:null,error:reasonFor(e),loading:false});
        }
    }, [request,action,params,enabled]);
    useEffect(() => {
        // Ignore results from the previous venue/month or an unmounted account.
        if (enabled) refresh();
        return () => { generation.current++; };
    }, [refresh, enabled]);
    return {...state,refresh};
}

function ReportToolbar({month, setMonth, report}) {
    // Use the backend's Caracas month (not handset UTC) after the first load.
    const latest = report.data?.today?.slice(0,7);
    const date = latest || new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:'America/Caracas'}).format(new Date());
    const base = /^\d{4}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0,7);
    const months = Array.from({length:12},(_,i) => {
        const [year,m] = base.split('-').map(Number);
        const d = new Date(Date.UTC(year,m-1-i,1));
        return {value:d.toISOString().slice(0,7), label:d.toLocaleDateString('es-VE',{month:'long',year:'numeric',timeZone:'UTC'})};
    });
    return <div className="hc-row hc-report-toolbar">
        <label>Mes<select aria-label="Mes de indicadores" value={month || report.data?.month || base} onChange={e=>setMonth(e.target.value)}>
            {months.map(m=><option key={m.value} value={m.value}>{m.label}</option>)}
        </select></label>
        <button className="quiet" disabled={report.loading} onClick={report.refresh}>{report.loading?'Consultando…':'Actualizar indicadores'}</button>
    </div>;
}

function Feedback({report}) {
    return <>{report.loading && <p aria-live="polite">Consultando información del club…</p>}{report.error && <p role="alert">{report.error}</p>}</>;
}

function Metric({label,value}) {
    return <div className="hc-metric"><strong>{value}</strong><small>{label}</small></div>;
}

function SiteMetrics({site, admin=false}) {
    return <div className="hc-metrics">
        <Metric label="Canjes confirmados" value={site.confirmed}/>
        <Metric label="Conductores distintos" value={site.drivers}/>
        <Metric label="Repitieron en el mes" value={site.repeat_drivers}/>
        <Metric label="Ahorro de conductores" value={money(site.saving)}/>
        <Metric label="Importe neto de canjes" value={money(site.net)}/>
        <Metric label="Entradas entregadas" value={site.tickets}/>
        {admin && <><Metric label="Descuento del aliado" value={money(site.merchant)}/><Metric label="Subsidio Higo" value={money(site.subsidy)}/></>}
    </div>;
}

function Inventory({rows, admin=false}) {
    const [all,setAll] = useState(false);
    const alert = o => o.state === 'sold_out' || o.state === 'unavailable' ||
        (o.state === 'active' && (o.days_left<=7 || o.remaining<=Math.max(1,Math.ceil(o.capacity*.2))));
    const selected = all ? rows : rows.filter(o=>alert(o) || o.state==='active' || o.state==='scheduled');
    const ordered = [...selected].sort((a,b)=>Number(alert(b))-Number(alert(a)) || a.days_left-b.days_left);
    return <div className="hc-insights">
        <div className="hc-row"><h3>Cupos y vigencia actual</h3>
            <button className="quiet" onClick={()=>setAll(x=>!x)}>{all?'Solo vigentes y alertas':'Ver todos los convenios'}</button>
        </div>
        <p>Señales de atención: 7 días o menos para el cierre, 20% o menos de cupos libres, agotado o sin operador habilitado. No modifican el convenio automáticamente.</p>
        {!ordered.length && <p>Sin convenios para esta vista.</p>}
        {ordered.map(o=><article className="hc-item" key={o.id}>
            <div className="hc-row"><b>{o.title}</b><span className={alert(o)?'hc-warning':'hc-tag'}>{offerStates[o.state] || o.state}</span></div>
            {admin && <small>{o.shop} · {o.municipality}</small>}
            <p>{o.confirmed} confirmados · {o.held} reservados · <b>{o.remaining} libres</b> de {o.capacity}</p>
            <progress aria-label={'Cupos ocupados de '+o.title} max={o.capacity} value={Math.min(o.capacity,o.confirmed+o.held)}/>
            <small>Vigencia hasta {day(o.ends)}{o.days_left>=0 && ' · '+o.days_left+' días para el cierre'}</small>
            {o.state==='active' && o.days_left<=7 && <span className="hc-warning">Próximo a vencer</span>}
            {o.state==='active' && o.remaining<=Math.max(1,Math.ceil(o.capacity*.2)) && <span className="hc-warning">Pocos cupos disponibles</span>}
        </article>)}
    </div>;
}

// The driver can still see historical confirmed receipts if the extra report
// is temporarily unavailable. Opening a case uses only the claim reference.
function CaseSummary({row}) {
    return <div className="hc-item">
        <div className="hc-row"><b>{row.title || categories[row.category]}</b><span className="hc-tag">{statuses[row.status]}</span></div>
        {row.shop && <small>{row.shop}</small>}
        <small>Reclamo {row.id} · {local(row.updated_at)}</small>
        <p>{categories[row.category]} · {row.description}</p>
        {row.response && <p><b>Respuesta de Higo:</b> {row.response}</p>}
        <small className="hc-reference">Canje {row.claim_id}</small>
    </div>;
}

function ComplaintForm({item, request, refresh, close}) {
    const [category,setCategory] = useState('discount');
    const [description,setDescription] = useState('');
    const [pending,setPending] = useState(false);
    const [error,setError] = useState('');
    const lock = useRef(false);
    async function submit(e) {
        e.preventDefault();
        if (lock.current) return;
        if (description.trim().length<10 || description.trim().length>500) {
            setError('Describe lo ocurrido en 10 a 500 caracteres.'); return;
        }
        lock.current=true;setPending(true);setError('');
        try {
            const result = await request('insights',{action:'case_create',claim:item.id,category,description:description.trim()});
            if (result?.ok) { await refresh(); close(); }
            else setError('No se pudo verificar el registro del reclamo. Consulta antes de repetir.');
        } catch(e) {setError(reasonFor(e));}
        finally {lock.current=false;setPending(false);}
    }
    return <form onSubmit={submit} className="hc-case-form">
        <label>Motivo<select value={category} onChange={e=>setCategory(e.target.value)} disabled={pending}>
            {Object.entries(categories).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>Describe lo ocurrido<textarea value={description} onChange={e=>setDescription(e.target.value)}
            minLength={10} maxLength={500} rows={4} required disabled={pending} placeholder="No incluyas datos bancarios, documentos ni códigos."/></label>
        <small>Un reclamo por canje confirmado. El equipo de Higo revisará el caso; no se ejecutarán reembolsos automáticos.</small>
        {error && <p role="alert">{error}</p>}
        <div className="hc-row"><button disabled={pending}>{pending?'Enviando…':'Enviar reclamo'}</button>
            <button type="button" className="quiet" disabled={pending} onClick={close}>Cerrar</button></div>
    </form>;
}

export function DriverActivity({data, request}) {
    const [open,setOpen] = useState(false);
    const [month,setMonth] = useState('');
    const [form,setForm] = useState(null);
    const report = useReport(request,'driver',{month},open);
    const reportData = report.data;
    const cases = reportData?.cases || [];
    return <>
        <section>
            <div className="hc-row"><h3>Mi actividad en el club</h3><button className="quiet" aria-expanded={open} onClick={()=>{setOpen(v=>!v);setForm(null);}}>{open?'Ocultar indicadores':'Ver ahorro mensual y reclamos'}</button></div>
            {open && <>
                <ReportToolbar month={month} setMonth={setMonth} report={report}/>
                <Feedback report={report}/>
                {reportData?.metrics && <>
                    <div className="hc-metrics">
                        <Metric label="Ahorro del mes" value={money(reportData.metrics.saving)}/>
                        <Metric label="Canjes del mes" value={reportData.metrics.confirmed}/>
                        <Metric label="Entradas del mes" value={reportData.metrics.tickets}/>
                        <Metric label="Canjes acumulados" value={reportData.metrics.total_confirmed}/>
                    </div>
                    <h3>Mis reclamos</h3>
                    {!cases.length && <p>No tienes reclamos registrados.</p>}
                    {cases.map(row=><CaseSummary key={row.id} row={row}/>)}
                    {cases.length===50 && <small>Mostrando los 50 reclamos actualizados más recientemente.</small>}
                </>}
            </>}
        </section>
        <h3>Mis canjes</h3>
        {data.history.length===0 && <p>Todavía no has utilizado beneficios.</p>}
        {data.history.map(item=>{
            const existing=cases.find(row=>row.claim_id===item.id);
            return <section key={item.id}>
                <b>{item.title} · {item.kind==='event'?'Entrada':money(item.saving)}</b>
                <p>{item.shop} · {local(item.redeemed_at)}</p><small className="hc-reference">Referencia {item.id}</small>
                {existing?<span className="hc-tag">Reclamo: {statuses[existing.status]}</span>:
                    form===item.id?<ComplaintForm item={item} request={request} refresh={report.refresh} close={()=>setForm(null)}/>:
                    <button className="quiet" onClick={()=>{setOpen(true);setForm(item.id);}}>Reportar problema</button>}
            </section>;
        })}
    </>;
}

export function VenueInsights({venue, request}) {
    const [open,setOpen] = useState(false);
    const [month,setMonth] = useState('');
    const report = useReport(request,'venue',{venue,month},open);
    return <div className="hc-insights">
        <div className="hc-row"><h3>Rendimiento de esta sede</h3><button className="quiet" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Ocultar rendimiento':'Ver rendimiento y cupos'}</button></div>
        {open && <>
            <ReportToolbar month={month} setMonth={setMonth} report={report}/>
            <Feedback report={report}/>
            {report.data?.site && <><SiteMetrics site={report.data.site}/>
                <small>El importe neto representa el valor calculado de los canjes, no una verificación bancaria.</small>
                <Inventory rows={report.data.inventory || []}/></>}
        </>}
    </div>;
}

function Cohort({label,total,renewed}) {
    return <div className="hc-item">
        <b>{label}</b>
        <strong>{total?Math.round(renewed*1000/total)/10+'%':'Sin muestra'}</strong>
        <small>{renewed} renovaron de {total} conductores</small>
        {total>0 && <progress aria-label={label} max={total} value={renewed}/>}
    </div>;
}

export function AdminInsights({request}) {
    const [month,setMonth] = useState('');
    const [siteId,setSiteId] = useState('');
    const report=useReport(request,'admin',{month});
    const d=report.data;
    return <>
        <section>
            <h3>Indicadores del club</h3>
            <ReportToolbar month={month} setMonth={setMonth} report={report}/>
            <Feedback report={report}/>
            {d?.metrics && <>
                <div className="hc-metrics">
                    <Metric label="Canjes confirmados" value={d.metrics.confirmed}/>
                    <Metric label="Conductores distintos" value={d.metrics.drivers}/>
                    <Metric label="Ahorro de conductores" value={money(d.metrics.saving)}/>
                    <Metric label="Descuento del aliado" value={money(d.metrics.merchant)}/>
                    <Metric label="Subsidio Higo" value={money(d.metrics.subsidy)}/>
                    <Metric label="Importe neto de canjes" value={money(d.metrics.net)}/>
                    <Metric label="Entradas entregadas" value={d.metrics.tickets}/>
                    <Metric label="Reclamos pendientes (actual)" value={d.case_counts.open+d.case_counts.in_review}/>
                </div>
                <small>Los importes son USD de canjes confirmados. El valor neto representa el precio con descuento; no es ingreso de Higo ni confirmación bancaria.</small>
            </>}
        </section>
        {d?.renewal && <section>
            <h3>Renovación de membresías</h3>
            <div className="hc-pair">
                <Cohort label="Usaron Higo Club" total={d.renewal.club_total} renewed={d.renewal.club_renewed}/>
                <Cohort label="Sin canjes previos" total={d.renewal.other_total} renewed={d.renewal.other_renewed}/>
            </div>
            {(d.renewal.club_total<10 || d.renewal.other_total<10) && <p>La muestra es insuficiente para sacar conclusiones sobre fidelización.</p>}
            <small>Un primer vencimiento pagado semanal o mensual por conductor en el mes, con 7 días completos de seguimiento. Uso del club: canje confirmado en los 30 días previos al vencimiento. Renovación: otro plan pagado que amplía la vigencia, pagado hasta 7 días antes o después del vencimiento. Comparación descriptiva, no causal.</small>
        </section>}
        {d?.sites && <section>
            <h3>Rendimiento por sede</h3>
            <label>Sede<select value={siteId} onChange={e=>setSiteId(e.target.value)}>
                <option value="">Todas las sedes</option>
                {d.sites.map(s=><option key={s.id} value={s.id}>{s.shop} · {s.municipality}</option>)}
            </select></label>
            {!d.sites.length && <p>No hay sedes registradas.</p>}
            {d.sites.filter(s=>!siteId || s.id===siteId).map(s=><article className="hc-item" key={s.id}>
                <b>{s.shop} · {s.municipality}</b><small>{s.address}</small><SiteMetrics site={s} admin/>
            </article>)}
            <Inventory rows={(d.inventory || []).filter(o=>!siteId || o.venue===siteId)} admin/>
        </section>}
    </>;
}

function CaseAction({row, request, refresh}) {
    const next = row.status==='open'?['in_review','resolved']:row.status==='in_review'?['resolved']:['in_review'];
    const [status,setStatus]=useState(next[0]);
    const [reason,setReason]=useState('');
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    const lock=useRef(false);
    async function submit(e) {
        e.preventDefault();
        if(lock.current) return;
        if(reason.trim().length<3 || reason.trim().length>200){setError('Escribe una respuesta de 3 a 200 caracteres.');return;}
        lock.current=true;setBusy(true);setError('');
        try {
            const r=await request('insights',{action:'case_state',case:row.id,expected:row.status,status,reason:reason.trim()});
            if(r?.ok) await refresh();
        } catch(e){setError(reasonFor(e));}
        finally{lock.current=false;setBusy(false);}
    }
    return <details>
        <summary>Gestionar reclamo</summary>
        <form onSubmit={submit}>
            <label>Nuevo estado<select value={status} onChange={e=>setStatus(e.target.value)} disabled={busy}>
                {next.map(s=><option value={s} key={s}>{statuses[s]}</option>)}
            </select></label>
            <label>Respuesta visible para el conductor<textarea value={reason} onChange={e=>setReason(e.target.value)} required rows={3} minLength={3} maxLength={200} disabled={busy}/></label>
            <small>Queda auditada. No registra reembolso ni restituye un cupo.</small>
            {error && <p role="alert">{error}</p>}
            <button disabled={busy}>{busy?'Guardando…':'Guardar respuesta'}</button>
        </form>
    </details>;
}

export function AdminCases({request}) {
    const [status,setStatus]=useState('pending');
    const [reference,setReference]=useState('');
    const [submitted,setSubmitted]=useState('');
    const [error,setError]=useState('');
    const report=useReport(request,'case_list',{status,reference:submitted});
    function search(e){
        e.preventDefault();const q=reference.trim();
        if(q && !refPattern.test(q)){setError('Ingresa la referencia completa del canje o reclamo.');return;}
        setError('');if(q===submitted)report.refresh();else setSubmitted(q);
    }
    return <section>
        <h3>Reclamos del club</h3>
        <label>Estado<select value={status} onChange={e=>{setStatus(e.target.value);setSubmitted('');setReference('');setError('');}}>
            <option value="pending">Pendientes</option><option value="open">Recibidos</option>
            <option value="in_review">En revisión</option><option value="resolved">Resueltos</option><option value="all">Todos</option>
        </select></label>
        <form onSubmit={search}>
            <label>Referencia del canje o reclamo<input value={reference} onChange={e=>setReference(e.target.value)} maxLength={36} placeholder="Referencia completa (opcional)" /></label>
            <button>Buscar reclamos</button>
        </form>
        {error && <p role="alert">{error}</p>}
        <Feedback report={report}/>
        {report.data && <>
            {!report.data.cases?.length && <p>No hay reclamos para esta consulta.</p>}
            {report.data.cases?.slice(0,50).map(row=><article key={row.id+'-'+row.status+'-'+row.updated_at}>
                <CaseSummary row={row}/><small>{row.municipality}</small>
                <CaseAction row={row} request={request} refresh={report.refresh}/>
            </article>)}
            {report.data.more && <p>Se muestran los 50 casos más recientes. Usa el filtro de estado o una referencia para consultar otros casos.</p>}
            <button className="quiet" onClick={report.refresh}>Actualizar reclamos</button>
        </>}
    </section>;
}
