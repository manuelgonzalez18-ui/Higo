import React,{useEffect,useRef,useState} from 'react';
import {Link,useLocation,useNavigate} from 'react-router-dom';
import {supabase} from '../services/supabase';
import LegalConsentText from '../components/LegalConsentText';
import {inviteRequest} from './inviteApi';
import AllyWelcome from './AllyWelcome';

export default function AllyEnrollment() {
    const token = new URLSearchParams(useLocation().search).get('token') || '';
    const [info,setInfo]=useState(null);
    const [loading,setLoading]=useState(true);
    const [busy,setBusy]=useState(false);
    const [done,setDone]=useState(false);
    const [error,setError]=useState('');
    const [refresh,setRefresh]=useState(0);
    const lock=useRef(false);
    const navigate=useNavigate();
    useEffect(()=>{
        let active=true;
        setInfo(null);setLoading(true);setError('');
        if (!/^[a-f0-9]{64}$/.test(token)) {
            setLoading(false);setError('Invitación no disponible. Solicita un nuevo enlace a Higo.');
            return;
        }
        inviteRequest('inspect',{token}).then(r=>{if(active)setInfo(r.invitation);})
            .catch(e=>{if(active)setError(e.message);})
            .finally(()=>{if(active)setLoading(false);});
        return ()=>{active=false;};
    },[token,refresh]);
    async function accept(e) {
        e.preventDefault();
        if(lock.current||!info)return;
        const form=e.currentTarget;
        const values=new FormData(form);
        const password=String(values.get('password')||'');
        if(!info.existing && (password!==values.get('confirm') || new TextEncoder().encode(password).length>72)){
            setError('Las claves deben coincidir y tener como máximo 72 bytes.');return;
        }
        lock.current=true;setBusy(true);setError('');
        try {
            if(!info.existing){
                await inviteRequest('create',{token,password});
                // If sign-in or binding fails, retry as an existing account, not signup.
                setInfo(v=>({...v,existing:true,confirmed:true}));
            }
            const {data: auth,error: authError}=await supabase.auth.signInWithPassword({email:info.email,password});
            if(authError||!auth?.user)throw new Error('No se pudo iniciar sesión. Verifica tu contraseña y que el correo esté confirmado.');
            const {data: linked,error: linkError}=await supabase.rpc('higo_club_invite_accept',{p_token:token});
            if(linkError||!linked?.ok)throw new Error(linkError?.message||'No se pudo vincular la sede.');
            // Match the regular Higo single-session contract AFTER provisioning the profile.
            const sid=self.crypto.randomUUID();
            localStorage.setItem('session_id',sid);
            localStorage.setItem('login_grace_until',String(Date.now()+20000));
            const {error: sessionError}=await supabase.from('profiles').update({current_session_id:sid}).eq('id',auth.user.id).select('id').single();
            form.reset();
            if(sessionError){
                await supabase.auth.signOut({scope:'local'});
                throw new Error('La sede ya está vinculada. Inicia sesión desde el portal de aliados para continuar.');
            }
            setDone(true);
            // Do not retain the invitation token in the address bar or history.
            navigate('/club/bienvenida',{replace:true});
        }catch(err){setError(err.message||'No se pudo completar el acceso.');}
        finally{lock.current=false;setBusy(false);}
    }
    if(done)return <AllyWelcomePage/>;
    return <div className="hc-screen"><main className="hc hc-narrow">
        <header className="hc-top"><h1>Higo <span>Club</span></h1></header>
        {loading?<section><p role="status">Verificando invitación…</p></section>:<section>
            <h2>{info?'Activa tu acceso de aliado':'Invitación Higo Club'}</h2>
            {error&&<p role="alert">{error}</p>}
            {info?<><b>{info.shop}</b><p>{info.address}</p>
                <p>{info.name}, este acceso es personal y está vinculado únicamente a la sede autorizada.</p>
                <form onSubmit={accept}>
                    <label>Correo electrónico<input type="email" readOnly value={info.email}/></label>
                    {info.existing&&!info.confirmed?<p>Confirma tu correo mediante el mensaje de registro de Higo antes de continuar. No se modificará tu cuenta existente.</p>:<>
                        <label>{info.existing?'Contraseña de Higo':'Crea tu contraseña'}<input name="password" type="password" autoComplete={info.existing?'current-password':'new-password'} required minLength={info.existing?1:10} maxLength={info.existing?undefined:72}/></label>
                        {!info.existing&&<><small>Mínimo 10 caracteres. No compartas tu contraseña.</small><label>Repite tu contraseña<input name="confirm" type="password" autoComplete="new-password" required minLength={10} maxLength={72}/></label></>}
                        <button disabled={busy}>{busy?'Activando acceso…':info.existing?'Iniciar sesión y activar':'Crear cuenta y activar'}</button>
                        <LegalConsentText actionLabel={info.existing?'Iniciar sesión y activar':'Crear cuenta y activar'}/>
                    </>}
                </form>
                {info.existing&&<p><Link to="/auth?club=aliados">¿Olvidaste tu contraseña?</Link> · Reabre esta invitación después de recuperarla.</p>}
                {error&&<button className="quiet" disabled={busy} onClick={()=>setRefresh(x=>x+1)}>Consultar invitación nuevamente</button>}
            </>:<><p>Si el enlace venció o fue cancelado, solicita al operador de Higo que envíe otro.</p>
                <button className="quiet" onClick={()=>setRefresh(x=>x+1)}>Reintentar consulta</button></>}
            <Link to="/club/aliados">Ir al portal de aliados</Link>
        </section>}
    </main></div>;
}

export function AllyWelcomePage(){
    return <div className="hc-screen"><main className="hc hc-narrow">
        <header className="hc-top"><h1>Higo <span>Club</span></h1></header>
        <section><h2>Bienvenido a Higo Club</h2><p>Consulta los beneficios y canjes de las sedes que tienes autorizadas.</p>
            <AllyWelcome/><Link className="hc-link" to="/club/aliados">Abrir portal de aliados</Link>
        </section>
    </main></div>;
}
