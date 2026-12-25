import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import ReceiptLookup from './ReceiptLookup';
import AllyInvitations from './AllyInvitations';
import { AdminInsights, AdminCases } from './ClubInsights';
import { cents, day, local, money, normalizeOffer, kinds, vehicles } from './rules.mjs';

function Action({children, action, label, execute, fixed = {}, done}) {
    const [error, setError] = useState('');
    async function submit(e) {
        e.preventDefault();
        const form = e.currentTarget;
        const values = new FormData(form);
        let args = {...Object.fromEntries(values), ...fixed};
        setError('');
        try {
            if (action === 'offer') args = normalizeOffer({...args, vehicles: values.getAll('vehicles')});
            if (action === 'venue') args.independent = args.independent === 'on';
            if (action === 'budget' || action === 'cost') args.amount = cents(args.amount);
        } catch (err) { setError(err.message); return; }
        const result = await execute(action, args, 'Cambio registrado en la auditoría del club.');
        if (result?.ok) {
            form.reset();
            done?.(result);
        }
    }
    return <form onSubmit={submit}>
        {children}
        <label>Motivo del cambio<input name="reason" required minLength={3} maxLength={200} placeholder="Quedará en la auditoría" /></label>
        {error && <p role="alert">{error}</p>}
        <button>{label}</button>
    </form>;
}

function Venue({data, execute, site, done}) {
    return <Action action="venue" label={site ? 'Guardar sede' : 'Registrar sede'} execute={execute} done={done}
        fixed={site ? {venue:site.id, municipality:site.municipality_id, shop:site.shop} : {}}>
        {!site && <>
            <label>Municipio<select name="municipality" required>
                {data.cities.filter(c => c.active).map(c => <option key={c.id} value={c.id}>{c.state} · {c.name}</option>)}
            </select></label>
            <label>Nombre del comercio<input name="shop" required minLength={2} maxLength={80} /></label>
        </>}
        <label>Dirección<input name="address" defaultValue={site?.address} minLength={2} maxLength={150} required /></label>
        <label>Horario<input name="hours" defaultValue={site?.hours} minLength={2} maxLength={100} required /></label>
        <label className="hc-check"><input type="checkbox" name="independent" defaultChecked={site?.independent ?? false} /> Comercio independiente</label>
    </Action>;
}

function Amount({name, label, value, min=0, max=1000000}) {
    return <label>{label} (USD)<input name={name} type="number" step="0.01" min={min} max={max} defaultValue={value === undefined ? '' : value/100} required /></label>;
}

function Offer({site, offer, data, execute, done}) {
    const [kind, setKind] = useState(offer?.kind || 'wash');
    const [fund, setFund] = useState(offer?.campaign_limit ? 'higo' : 'ally');
    const event = kind === 'event';
    return <Action action="offer" label={offer ? 'Guardar convenio' : 'Guardar borrador'} execute={execute} done={done}
        fixed={{venue:site.id, kind, offer:offer?.id}}>
        <label>Beneficio<input required name="title" minLength={2} maxLength={90} defaultValue={offer?.title} readOnly={!!offer} /></label>
        <label>Categoría<select value={kind} disabled={!!offer} onChange={e => setKind(e.target.value)}>
            {Object.entries(kinds).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
        <div className="hc-row">{Object.entries(vehicles).map(([k,v]) => <label className="hc-check" key={k}>
            <input name="vehicles" type="checkbox" value={k} defaultChecked={offer?.vehicles.includes(k) ?? true} />{v}</label>)}</div>
        <div className="hc-pair">
            <label>Desde<input type="date" name="starts" defaultValue={offer?.starts || data.today} required /></label>
            <label>Hasta<input type="date" name="ends" defaultValue={offer?.ends} required /></label>
        </div>
        <label>Cupos totales<input type="number" name="capacity" min={1} max={5000} defaultValue={offer?.capacity} required /></label>
        {event ? <label>Viajes mínimos en 30 días<input name="min_trips" type="number" min={1} max={500} required defaultValue={offer?.min_trips || 5} /></label>
            : <>
                <div className="hc-pair">
                    <Amount name="car" label="Carro y camioneta" value={offer?.car} min={1} max={100000} />
                    <Amount name="moto" label="Moto" value={offer?.moto} min={1} max={100000} />
                </div>
                <label>Descuento (%)<input name="rate" type="number" min={1} max={100} defaultValue={offer?.rate} required /></label>
                <label>Quién cubre el descuento<select name="funding" value={fund} onChange={e => setFund(e.target.value)}>
                    <option value="ally">Comercio · aporte de Higo $0</option>
                    <option value="higo">Higo · campaña excepcional</option>
                </select></label>
                {fund === 'higo' && <>
                    <p>El cierre debe estar dentro del mes actual. Disponible global {money(data.ceiling-data.spent-data.held)}.</p>
                    <Amount name="limit" label="Tope de esta campaña" value={offer?.campaign_limit} min={0.01} />
                </>}
            </>}
        {offer && <label className="hc-check"><input name="active" type="checkbox" defaultChecked={offer.active} /> Activar convenio durante la vigencia</label>}
        {!site.operators.length && <p>Antes de activar el convenio debes asignar una cuenta a la sede.</p>}
    </Action>;
}

function Partners({data, execute}) {
    const [id, setId] = useState('');
    const [edit, setEdit] = useState(null);
    const site = data.venues.find(v => v.id === id);
    const offers = data.offers.filter(o => o.venue_id === id);
    const choose = key => { setId(key); setEdit(null); };
    return <>
        <div className="hc-row"><h3>Comercios y convenios</h3><Link to="/club/aliados">Portal del aliado →</Link></div>
        <label>Sede<select value={id} onChange={e => choose(e.target.value)}>
            <option value="">Registrar una sede</option>
            {data.venues.map(v => <option key={v.id} value={v.id}>{v.shop} · {v.address}</option>)}
        </select></label>
        {!site ? <section className="hc-narrow"><Venue data={data} execute={execute} done={r => choose(r.id)} /></section> :
            <div className="hc-grid" key={site.id}>
                <section>
                    <h3>{site.shop}</h3><p>{site.address} · {site.hours}</p>
                    <details><summary>Editar sede</summary><Venue data={data} site={site} execute={execute} /></details>
                    <AllyInvitations key={id} venue={id} />
                    <h3>Operadores con acceso</h3>
                    <p>También puedes vincular manualmente una cuenta Higo individual con correo confirmado. El permiso se limita a esta sede.</p>
                    {site.operators.map(u => <details key={u.id}>
                        <summary>{u.email}</summary>
                        <p>Retirar al último operador pausa los convenios de esta sede.</p>
                        <Action action="revoke" execute={execute} label="Retirar acceso" fixed={{venue:id,user:u.id}} done={() => setEdit(null)} />
                    </details>)}
                    <Action action="assign" execute={execute} label="Vincular cuenta" fixed={{venue:id}}>
                        <label>Correo del operador<input type="email" name="email" required /></label>
                    </Action>
                </section>
                <section>
                    <div className="hc-row"><h3>Convenios</h3><button onClick={() => setEdit({})}>Nuevo</button></div>
                    {!offers.length && !edit && <p>Guarda un borrador y revisa sus condiciones antes de activarlo.</p>}
                    {offers.map(o => <div key={o.id} className="hc-item">
                        <b>{o.title}</b>
                        <p>{!o.active ? 'Inactivo' : data.today > o.ends ? 'Vencido' : data.today < o.starts ? 'Programado' : 'Activo'} · {day(o.ends)}</p>
                        <p>{o.confirmed} canjes · {o.occupied} de {o.capacity} cupos ocupados</p>
                        <p>{o.campaign_limit ? 'Higo comprometido ' + money(o.committed) + ' de ' + money(o.campaign_limit) : 'Financiado por el aliado'}</p>
                        <button className="quiet" onClick={() => setEdit(o)}>Revisar y editar</button>
                        {o.active && <details><summary>Pausar</summary><Action action="pause" execute={execute} fixed={{offer:o.id}} label="Confirmar pausa" done={() => setEdit(null)} /></details>}
                    </div>)}
                    {edit && <><div className="hc-row"><h3>{edit.id ? 'Revisar convenio' : 'Nuevo borrador'}</h3>
                        <button className="quiet" onClick={() => setEdit(null)}>Cerrar</button></div>
                        <Offer key={edit.id || 'new'} site={site} data={data} execute={execute} offer={edit.id ? edit : null} done={() => setEdit(null)} /></>}
                </section>
            </div>}
        <details><summary>Prueba de fundador</summary>
            <p>Da acceso a descuentos durante 30 días desde la autorización. Solo una vez por cuenta. Las entradas requieren un plan pagado.</p>
            <div className="hc-grid">{['trial','end_trial'].map(a => <section key={a}>
                <Action action={a} execute={execute} label={a === 'trial' ? 'Otorgar 30 días' : 'Cancelar prueba'}>
                    <label>Correo del conductor<input name="email" type="email" required /></label>
                </Action>
            </section>)}</div>
        </details>
    </>;
}

function Costs({data, execute}) {
    return <>
        <section className="hc-hero">
            <p>Disponible en {data.today.slice(0,7)} · Hora de Caracas</p>
            <strong>{money(data.ceiling-data.spent-data.held)}</strong>
            <p>Tope {money(data.ceiling)} · Apartado {money(data.held)} · Confirmado {money(data.spent)}</p>
        </section>
        <details><summary>Ajustar presupuesto de Higo</summary>
            <p>El límite se comparte entre todos los municipios y vuelve a cero al comenzar el mes.</p>
            <Action label="Guardar límite" action="budget" execute={execute} key={data.ceiling}>
                <Amount name="amount" value={data.ceiling} label="Tope global mensual" />
            </Action>
        </details>
        <div className="hc-grid">{data.cities.map(c => {
            const active = new Set(data.offers.filter(o => o.active && o.starts <= data.today && o.ends >= data.today).map(o => o.venue_id));
            const independent = new Set(data.venues.filter(v => c.active && v.independent && v.municipality_id === c.id && active.has(v.id)).map(v => v.shop.trim().toLowerCase()));
            return <section key={c.id}>
                <h3>{c.state} · {c.name}</h3>
                <p>{independent.size} comercios independientes activos</p>
                <p>{c.count} canjes · {c.tickets} entradas</p>
                <p>Aporte del comercio {money(c.merchant)}</p>
                <p>Subsidios de Higo {money(c.subsidy)}</p>
                <p>Operación {c.cost == null ? 'sin cargar' : money(c.cost)}</p>
                <b>{c.cost == null ? 'Costo parcial' : 'Costo de Higo'} {money(c.subsidy + (c.cost ?? 0))}</b>
                <details><summary>Actualizar gasto mensual</summary>
                    <Action label="Guardar total" action="cost" key={c.cost} execute={execute} fixed={{municipality:c.id}}>
                        <Amount name="amount" label="Operación acumulada del mes" value={c.cost ?? undefined} />
                    </Action>
                </details>
            </section>;
        })}</div>
    </>;
}

export default function AdminClub({data, execute, request}) {
    const [tab, select] = useState('Aliados');
    return <>
        <div className="hc-tabs">{['Aliados','Indicadores','Reclamos','Costos','Actividad'].map(t =>
            <button key={t} aria-pressed={t === tab} onClick={() => select(t)}>{t}</button>)}</div>
        {tab === 'Aliados' && <Partners data={data} execute={execute} />}
        {tab === 'Indicadores' && <AdminInsights request={request} />}
        {tab === 'Reclamos' && <AdminCases request={request} />}
        {tab === 'Costos' && <Costs data={data} execute={execute} />}
        {tab === 'Actividad' && <><section><ReceiptLookup execute={execute} admin /></section><div className="hc-grid">
            <section><h3>Últimos canjes</h3>
                {!data.recent.length && <p>No hay entregas confirmadas.</p>}
                {data.recent.map(r => <div className="hc-item" key={r.id}>
                    <b>{r.title} · {r.shop}</b><p>{local(r.redeemed_at)} · Ahorro {money(r.saving)} · Higo {money(r.subsidy)}</p><small>{r.id}</small>
                </div>)}
            </section>
            <section><h3>Auditoría</h3>
                {!data.audit.length && <p>No hay cambios registrados.</p>}
                {data.audit.map((r,i) => <div className="hc-item" key={i}>
                    <b>{r.reason}</b><p>{local(r.created_at)} · {r.action}</p></div>)}
            </section></div></>}
    </>;
}

