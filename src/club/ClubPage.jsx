import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../services/supabase';
import AdminNav from '../components/AdminNav';
import AdminClub from './AdminClub';
import ReceiptLookup from './ReceiptLookup';
import AllyWelcome from './AllyWelcome';
import { DriverActivity, VenueInsights } from './ClubInsights';
import { day, local, money, reasonFor, unavailable, vehicles, kinds } from './rules.mjs';
import './club.css';
import { isClubBrowserPortal } from './entry.mjs';

function HigoPayLink({children}) {
    return isClubBrowserPortal(window.location)
        ? <a href="https://higoapp.com/#/higo-pay">{children}</a>
        : <Link to="/higo-pay">{children}</Link>;
}

async function request(action, payload = {}) {
    const controller = new AbortController();
    let timer;
    try {
        const call = action === 'receipts'
            ? supabase.rpc('higo_club_receipts', {p_venue: payload.venue || null, p_reference: payload.reference || null})
            : action === 'insights'
                ? supabase.rpc('higo_club_insights', {p_action: payload.action, p_data: Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'action'))})
                : supabase.rpc('higo_club_rpc', { p_action: action, p_data: payload });
        const task = typeof call.abortSignal === 'function' ? call.abortSignal(controller.signal) : call;
        const {data, error} = await Promise.race([task, new Promise((_, reject) => {
            timer = setTimeout(() => {
                reject(new Error('club_timeout'));
                controller.abort();
            }, 12000);
        })]);
        if (error) throw error;
        if (data?.error) throw { club: true, message: data.error };
        if (!data) throw new Error();
        return data;
    } finally {
        clearTimeout(timer);
    }
}

export default function ClubPage({view}) {
    const [account, setAccount] = useState(undefined);
    const [signingOut, setSigningOut] = useState(false);
    const [sessionError, setSessionError] = useState('');
    useEffect(() => {
        let active = true;
        const {data} = supabase.auth.onAuthStateChange((_, session) => {
            if (active) setAccount(session?.user?.id || null);
        });
        return () => { active = false; data.subscription.unsubscribe(); };
    }, []);
    const target = view === 'admin' ? '/admin' : '/auth?club=' + (view === 'stores' ? 'aliados' : 'beneficios');
    async function changeAccount() {
        if (signingOut) return;
        setSigningOut(true); setSessionError('');
        try {
            const {error} = await supabase.auth.signOut({scope:'local'});
            if (error) throw error;
            // Local logout only; the standard Higo login manages the session ID.
            setAccount(null);
        } catch { setSessionError('No se pudo cerrar esta sesión. Intenta nuevamente.'); }
        finally { setSigningOut(false); }
    }
    return <div className="hc-screen">
        {view === 'admin' && <AdminNav />}
        <main className="hc">
            <header className="hc-top"><h1>Higo <span>Club</span></h1>
                {view === 'catalog' && <HigoPayLink>← Higo Pay</HigoPayLink>}
                {view !== 'admin' && account && <button className="quiet" disabled={signingOut} onClick={changeAccount}>{signingOut ? 'Cerrando sesión…' : 'Cambiar cuenta'}</button>}
            </header>
            {import.meta.env.VITE_HIGO_CLUB_PREVIEW === 'true' && (
                <p role="note">Entorno de pruebas · Usa solo cuentas de prueba. Los canjes no tienen valor comercial.</p>
            )}
            {sessionError && <p role="alert">{sessionError}</p>}
            {account === undefined ? <p>Verificando sesión…</p> : account
                ? <Content key={account} view={view} />
                : <section><h2>{view === 'stores' ? 'Portal de aliados' : 'Acceso al club'}</h2>
                    <p>{view === 'stores' ? 'Usa la cuenta de Higo autorizada para tu sede.' : 'Ingresa con el correo y la contraseña de tu cuenta Higo Driver existente.'}</p>
                    <Link className="hc-link" to={target}>Iniciar sesión</Link>
                    {view === 'catalog' && <small>Si ingresas desde otro dispositivo, Higo puede cerrar la sesión anterior. Hazlo sin un viaje en curso.</small>}
                    {view === 'catalog' && <p><Link to="/club/aliados">Soy comercio aliado</Link></p>}
                    {view === 'stores' && <p><Link to="/club">Soy conductor</Link></p>}
                </section>}
        </main>
    </div>;
}

function Content({view}) {
    const [data, setData] = useState(null);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);
    const execute = useCallback(async (action, payload = {}, success = '') => {
        if (lock.current) return null;
        lock.current = true;
        setBusy(true);
        setMessage('');
        setError('');
        let result = null;
        try {
            result = await request(action, payload);
            if (success) setMessage(success);
            if (action === view) setData(result);
            else if (view !== 'stores' && action !== 'receipts') setData(await request(view));
        } catch (e) {
            if (e.code === '42501' || e.code === 'PGRST301') setData(null);
            setError(reasonFor(e));
        } finally {
            setBusy(false);
            lock.current = false;
        }
        return result;
    }, [view]);
    useEffect(() => {
        const timer = setTimeout(() => execute(view), 0);
        return () => clearTimeout(timer);
    }, [execute, view]);
    return <>
        <div className="hc-row">
            <h2>{{admin:'Administración',catalog:'Mis beneficios',stores:'Portal de aliados'}[view]}</h2>
            <button className="quiet" disabled={busy} onClick={() => execute(view)}>{busy ? 'Consultando…' : 'Actualizar'}</button>
        </div>
        <div className="hc-notice">
            {error && <p role="alert">{error}</p>}
            {message && <p role="status">{message}</p>}
        </div>
        {data && <fieldset disabled={busy}>
            {view === 'admin' && <AdminClub data={data} execute={execute} request={request} />}
            {view === 'catalog' && <Catalog data={data} execute={execute} />}
            {view === 'stores' && <Stores data={data} execute={execute} />}
        </fieldset>}
    </>;
}

function Catalog({data, execute}) {
    const [city, setCity] = useState('');
    const [now, setNow] = useState(() => Date.now());
    const pending = data.offers.some(o => o.current);
    useEffect(() => {
        if (!pending) return;
        const tick = setInterval(() => setNow(Date.now()), 1000);
        const poll = setInterval(() => { if (!document.hidden) execute('catalog'); }, 15000);
        return () => { clearInterval(tick); clearInterval(poll); };
    }, [pending, execute]);
    const offers = data.offers.filter(o => o.current || ((!city || city === o.municipality) && o.vehicles.includes(data.vehicle)));
    return <>
        <section className="hc-hero">
            <p>{vehicles[data.vehicle]} · {data.paid ? 'Membresía pagada' : data.eligible ? 'Acceso a descuentos' : 'Solo consulta'}</p>
            <strong>{money(data.savings)}</strong>
            <div>Ahorro en canjes confirmados</div>
            {!data.eligible && <HigoPayLink>Renovar en Higo Pay →</HigoPayLink>}
        </section>
        <label>Municipio<select value={city} onChange={e => setCity(e.target.value)}>
            <option value="">Toda la red</option>
            {[...new Set(data.offers.map(o => o.municipality))].map(v => <option key={v}>{v}</option>)}
        </select></label>
        {!offers.length && <section><h3>Sin beneficios disponibles</h3><p>Los convenios de tu vehículo aparecerán aquí cuando estén activos.</p></section>}
        <div className="hc-grid">{offers.map(o => {
            const current = o.current;
            const pin = current?.pin && Date.parse(current.pin_until) > now;
            const expired = current && Date.parse(current.expires) <= now;
            const price = current?.price ?? o.price;
            const saving = current?.saving ?? Math.round(price * o.rate / 100);
            const event = o.kind === 'event';
            const blocked = unavailable(o, data, now);
            const reserve = event && !current;
            return <section key={o.id}>
                <div className="hc-row"><span className="hc-tag">{kinds[o.kind]}</span><small>{o.municipality}</small></div>
                <h3 className="hc-title">{o.title}</h3>
                <p>{o.shop}</p>
                <p>{o.address} · {o.hours}</p>
                {event ? <p>Entrada patrocinada · {data.trips} de {o.min_trips} viajes en 30 días. Retira en un máximo de 24 horas, antes del cierre.</p>
                    : <><h2>{money(price-saving)} <del>{money(price)}</del></h2><p>Ahorras {money(saving)} · Una vez cada 30 días{o.kind === 'wash' && ' en toda la red'}.</p></>}
                <p>Hasta el {day(o.ends)} · {o.remaining} cupos libres</p>
                {expired ? <button onClick={() => execute('catalog')}>Plazo vencido · Actualizar</button> : <>
                    {current && event && <p>Reservada hasta {local(current.expires)}</p>}
                    {pin ? <div className="hc-pin"><b>{current.pin}</b><div>Válido por {Math.max(0, Math.ceil((Date.parse(current.pin_until)-now)/1000))} s</div></div>
                        : <button disabled={!!blocked} onClick={() => execute(reserve ? 'reserve' : 'issue', {offer:o.id})}>
                            {blocked || (reserve ? 'Reservar entrada' : 'Generar código de 5 minutos')}</button>}
                    {current && <button className="quiet" onClick={() => execute('release', {offer:o.id, claim:current.id}, 'Cupo liberado.')}>
                        {event ? 'Liberar entrada' : 'Anular código'}</button>}
                </>}
            </section>;
        })}</div>
        <DriverActivity data={data} request={request} />
    </>;
}

function Stores({data, execute}) {
    const [choice, setChoice] = useState('');
    const venue = data.stores.find(v => v.id === choice)?.id || data.stores[0]?.id;
    if (!venue) return <section><h3>Sin sede asignada</h3><p>Solicita al administrador de Higo que vincule tu correo confirmado al comercio.</p></section>;
    return <section className="hc-narrow">
        <label>Sede<select value={venue} onChange={e => setChoice(e.target.value)}>
            {data.stores.map(v => <option value={v.id} key={v.id}>{v.shop} · {v.address} · {v.municipality}</option>)}
        </select></label>
        <details><summary>Guía para comercios aliados</summary><AllyWelcome /></details>
        <Validation key={venue} venue={venue} execute={execute} />
        <ReceiptLookup key={'history-' + venue} venue={venue} execute={execute} />
        <VenueInsights key={'metrics-' + venue} venue={venue} request={request} />
    </section>;
}

function Validation({venue, execute}) {
    const [item, setItem] = useState(null);
    const [uncertain, setUncertain] = useState(false);
    async function validate(e) {
        e.preventDefault();
        const form = e.currentTarget;
        const pin = new FormData(form).get('pin');
        const result = await execute('check', {venue, pin});
        form.reset();
        setUncertain(false);
        setItem(result);
    }
    // A failed network response does not prove the database rejected the
    // confirmation. Recover the same receipt; never silently start a new sale.
    async function reconcile(claim) {
        const result = await execute('receipts', {venue, reference:claim.id});
        const receipt = result?.receipts?.find(row => row.id === claim.id && row.confirmed);
        if (receipt) {
            setItem({...claim, ...receipt});
            setUncertain(false);
        } else {
            setUncertain(true);
        }
    }
    async function confirm() {
        const result = await execute('confirm', {venue, claim:item.id, proof:item.proof});
        if (result?.confirmed) {
            setItem({...item, ...result});
            setUncertain(false);
        } else {
            setUncertain(true);
            await reconcile(item);
        }
    }
    if (!item) return <form onSubmit={validate}>
        <label>Código del conductor<input name="pin" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="6 dígitos" autoComplete="off" /></label>
        <button>Verificar código</button>
    </form>;
    return <>
        <h3>{item.confirmed ? 'Canje confirmado' : 'Confirma al entregar'}</h3>
        <p>{item.title} · {vehicles[item.vehicle]}</p>
        <h2>{item.kind === 'event' ? 'Entrada patrocinada' : 'Cobrar ' + money(item.price-item.saving)}</h2>
        {item.confirmed ? <p role="status">Referencia {item.id} · {local(item.redeemed_at)}</p>
            : <><p>El código vence el {local(item.pin_until)}.</p>
                {uncertain ? <>
                    <p role="alert">No se pudo confirmar el resultado de la entrega. No vuelvas a cobrar ni generes otro canje; consulta la referencia antes de reintentar.</p>
                    <p><small>Referencia {item.id}</small></p>
                    <button onClick={() => reconcile(item)}>Consultar estado del canje</button>
                    <button className="quiet" onClick={confirm}>Reintentar confirmación</button>
                </> : <button onClick={confirm}>Confirmar entrega</button>}
            </>}
        <button className="quiet" onClick={() => { setItem(null); setUncertain(false); }}>{item.confirmed ? 'Otro canje' : uncertain ? 'Volver al historial (no cobrar de nuevo)' : 'Volver sin confirmar'}</button>
    </>;
}


