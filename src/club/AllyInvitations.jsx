import React, { useCallback, useEffect, useRef, useState } from 'react';
import { inviteAdmin, inviteRequest } from './inviteApi';
import { local } from './rules.mjs';

const statuses = {accepted:'Aceptada',cancelled:'Cancelada',expired:'Vencida',pending:'Pendiente de aceptación'};
const deliveries = {sent:'Correo enviado',failed:'Error al enviar',pending:'Envío sin confirmar'};

export default function AllyInvitations({venue}) {
    const [rows,setRows] = useState([]);
    const [busy,setBusy] = useState(false);
    const [message,setMessage] = useState('');
    const [error,setError] = useState('');
    const lock = useRef(false);
    const refresh = useCallback(async () => {
        const data = await inviteAdmin('list',{venue});
        setRows(data?.invitations || []);
    },[venue]);
    useEffect(() => {
        let active=true;
        inviteAdmin('list',{venue}).then(data=>{if(active)setRows(data?.invitations || []);})
            .catch(()=>{if(active)setError('No se pudo cargar el historial de invitaciones.');});
        return ()=>{active=false;};
    },[venue]);
    async function perform(e, action, id) {
        e.preventDefault();
        if (lock.current) return;
        const form = e.currentTarget;
        const args = {...Object.fromEntries(new FormData(form)),venue,...(id?{id}:{})};
        lock.current=true; setBusy(true); setError(''); setMessage('');
        try {
            if (action==='cancel') {
                await inviteAdmin('cancel',args);
                setMessage('Invitación cancelada; el enlace anterior ya no funciona.');
            } else {
                const result=await inviteRequest('send',args,true);
                setMessage(result.email_sent?'Invitación enviada. El comercio debe aceptarla en un máximo de 72 horas.':
                    'La invitación quedó registrada, pero el correo no se pudo enviar. Reintenta desde el historial.');
            }
            form.reset();
        } catch (err) {setError(err.message);}
        finally {
            try { await refresh(); } catch {setError('No se pudo actualizar el historial. Pulsa Actualizar antes de reenviar.');}
            lock.current=false; setBusy(false);
        }
    }
    return <div className="hc-item">
        <h3>Invitar responsable</h3>
        <p>El operador recibe su enlace personal por correo, crea su acceso y queda vinculado a esta sede al aceptarlo.</p>
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        <fieldset disabled={busy}>
            <form onSubmit={e=>perform(e,'send')}>
                <label>Nombre del responsable<input name="name" required minLength={2} maxLength={100} autoComplete="off"/></label>
                <label>Correo del responsable<input name="email" required type="email" maxLength={160} autoComplete="off"/></label>
                <label>Motivo<input name="reason" required minLength={3} maxLength={200} defaultValue="Incorporación a Higo Club"/></label>
                <button>{busy?'Procesando…':'Enviar invitación'}</button>
            </form>
            <div className="hc-row"><h4>Invitaciones de la sede</h4><button type="button" className="quiet" onClick={()=>refresh().catch(()=>setError('No se pudo actualizar el historial.'))}>Actualizar</button></div>
            {!rows.length && <p>Sin invitaciones registradas.</p>}
            {rows.map(row=><div className="hc-item" key={row.id}>
                <b>{row.name}</b><p>{row.email}</p>
                <p>{statuses[row.status]} · {deliveries[row.delivery]}</p>
                {row.status!=='accepted' && row.status!=='cancelled' && <>
                    <small>Vence: {local(row.expires_at)}</small>
                    <details><summary>Reenviar o cancelar</summary>
                        <form onSubmit={e=>perform(e,'send',row.id)}>
                            <label>Motivo del reenvío<input name="reason" required minLength={3} maxLength={200}/></label>
                            <button>Reenviar invitación</button><small>El enlace anterior quedará invalidado.</small>
                        </form>
                        <form onSubmit={e=>perform(e,'cancel',row.id)}>
                            <label>Motivo de cancelación<input name="reason" required minLength={3} maxLength={200}/></label>
                            <button className="quiet">Cancelar invitación</button>
                        </form>
                    </details>
                </>}
            </div>)}
        </fieldset>
    </div>;
}
