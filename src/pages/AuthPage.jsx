
import React, { useState } from 'react';
import { supabase, withNetworkRetry } from '../services/supabase';
import { clubEnabled } from '../club/config';
import { clubLoginDestination, isClubBrowserPortal } from '../club/entry.mjs';
import { useLocation, useNavigate } from 'react-router-dom';
import LegalConsentText from '../components/LegalConsentText';
import { friendlyError } from '../utils/friendlyError';
import { withTimeout, withRetry } from '../utils/withTimeout';

// pending_referral_code: lo guardamos al signup cuando el user todavía
// no está autenticado (espera verificación por email). Antes vivía en
// localStorage para siempre — si el user nunca completaba o se anotaba
// en otro device, el código quedaba huérfano y se aplicaba a la primera
// sesión válida que viniera, semanas o meses después. Ahora va con TTL
// de 24h + validación de formato (UPPERCASE, alfanumérico, max 32 chars).
const PENDING_REF_TTL_MS = 24 * 60 * 60 * 1000;

const writePendingReferral = (code) => {
    if (!/^[A-Z0-9_-]{1,32}$/.test(code)) return; // formato inválido → no guarda.
    try {
        localStorage.setItem('pending_referral_code', JSON.stringify({
            code,
            exp: Date.now() + PENDING_REF_TTL_MS,
        }));
    } catch { /* QuotaExceeded / SecurityError: ignorar */ }
};

const readPendingReferral = () => {
    try {
        const raw = localStorage.getItem('pending_referral_code');
        if (!raw) return null;
        // Compat con format viejo (string plano sin wrapper).
        if (raw[0] !== '{') {
            localStorage.removeItem('pending_referral_code');
            return /^[A-Z0-9_-]{1,32}$/.test(raw) ? raw : null;
        }
        const parsed = JSON.parse(raw);
        if (!parsed?.code || !parsed?.exp || Date.now() > parsed.exp) {
            localStorage.removeItem('pending_referral_code');
            return null;
        }
        return /^[A-Z0-9_-]{1,32}$/.test(parsed.code) ? parsed.code : null;
    } catch {
        localStorage.removeItem('pending_referral_code');
        return null;
    }
};

const AuthPage = () => {
    const [loading, setLoading] = useState(false);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [fullName, setFullName] = useState('');
    const [phone, setPhone] = useState('');
    const [referralCode, setReferralCode] = useState('');
    const [isLogin, setIsLogin] = useState(true);
    const [message, setMessage] = useState('');
    // Detalle técnico crudo del último error (diagnóstico 2026-07-22: el
    // mensaje friendly ocultaba la causa real en dispositivos donde el
    // login falla). Se muestra chiquito debajo del mensaje para poder
    // reportarlo sin depuración USB.
    const [debugDetail, setDebugDetail] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    // H3.2 — flujo "Olvidé mi clave"
    const [showResetModal, setShowResetModal] = useState(false);
    const [resetEmail, setResetEmail] = useState('');
    const [resetSending, setResetSending] = useState(false);
    const navigate = useNavigate();
    const clubTarget = new URLSearchParams(useLocation().search).get('club');
    const clubRoute = clubLoginDestination(clubEnabled, clubTarget);
    const loginMode = isLogin || Boolean(clubRoute);

    const handlePasswordReset = async (e) => {
        e.preventDefault();
        if (!resetEmail || resetSending) return;
        setResetSending(true);
        try {
            // No leak de existencia: Supabase devuelve OK aunque el email
            // no exista. Mostramos siempre el mismo mensaje neutral.
            await withTimeout(supabase.auth.resetPasswordForEmail(resetEmail.trim().toLowerCase(), {
                redirectTo: `${isClubBrowserPortal(window.location) ? 'https://higoapp.com' : window.location.origin}/#/reset-password`,
            }));
            setMessage('Si el email existe en nuestro sistema, te enviamos un enlace para restablecer tu clave. Revisá tu bandeja de entrada (y spam).');
            setShowResetModal(false);
            setResetEmail('');
        } catch {
            // Tampoco filtramos error real: mensaje genérico.
            setMessage('Si el email existe en nuestro sistema, te enviamos un enlace para restablecer tu clave.');
            setShowResetModal(false);
        } finally {
            setResetSending(false);
        }
    };

    const handleAuth = async (e) => {
        e.preventDefault();
        setLoading(true);
        setMessage('');
        setDebugDetail('');

        try {
            if (loginMode) {
                // Login
                // La conexión a Supabase desde algunas redes es intermitente
                // ("Failed to fetch"). withRetry reintenta 3 veces ante errores
                // de red (no ante clave incorrecta); withTimeout evita que una
                // petición colgada bloquee el reintento.
                const { data: { user }, error } = await withRetry(
                    () => withTimeout(
                        supabase.auth.signInWithPassword({ email, password }),
                        15000,
                    ),
                    { attempts: 3, baseDelayMs: 1000 },
                );
                if (error) throw error;

                // ── Enforce Single Session — ESCRITURA TEMPRANA ──
                // Escribimos session_id ANTES de las llamadas secundarias.
                // Motivo (race del login intermitente, 2026-07-23): apenas
                // signInWithPassword resuelve, supabase-js emite SIGNED_IN y
                // App.jsx corre checkSession casi de inmediato. Si todavía no
                // escribimos session_id, el watcher ve local=null y
                // db=<sesión de OTRO equipo> y expulsa con "Sesión no
                // autorizada" — falso logout en el primer login desde un
                // dispositivo nuevo. Escribir temprano + una ventana de
                // gracia cierra la carrera.
                const newSessionId = self.crypto.randomUUID();
                localStorage.setItem('session_id', newSessionId);
                // Ventana de gracia: durante estos segundos el watcher NO
                // expulsa aunque la DB aún no refleje el nuevo session_id
                // (la escritura remota puede tardar/reintentar en redes
                // lentas). App.jsx lee esta marca.
                localStorage.setItem('login_grace_until', String(Date.now() + 20000));

                // A partir de acá el usuario YA está autenticado. Ninguna
                // llamada secundaria debe abortar el login: si falla el fetch
                // de rol, el update de sesión o el referral por un blip de
                // red, degradamos con defaults y seguimos (antes, un solo
                // "Failed to fetch" en esta cadena tumbaba TODO el login).
                let role = 'passenger';
                try {
                    const { data: profile } = await withNetworkRetry(() =>
                        supabase
                            .from('profiles')
                            .select('role')
                            .eq('id', user.id)
                            .single(),
                    );
                    if (profile?.role) role = profile.role;
                } catch (roleErr) {
                    console.warn('[AuthPage] No se pudo leer el rol; se usa passenger por defecto:', roleErr);
                }

                try {
                    const { error: sessionError } = await withNetworkRetry(() =>
                        supabase
                            .from('profiles')
                            .update({ current_session_id: newSessionId })
                            .eq('id', user.id),
                    );
                    if (sessionError) {
                        console.error('[AuthPage] Error updating session_id in profiles:', sessionError);
                    }
                } catch (sessErr) {
                    // La DB no quedó con el session_id nuevo; el watcher lo
                    // reconciliará (si db estaba null lo setea; si había uno
                    // viejo, la ventana de gracia da tiempo a un reintento).
                    console.warn('[AuthPage] No se pudo persistir session_id ahora:', sessErr);
                }

                // Si quedó un referral pendiente del signup, registrarlo ahora.
                // El código viene wrapeado con TTL — si pasó más de 24h se
                // descarta limpio (caso: usuario abandona, vuelve semanas
                // después por otro motivo, no debería arrastrar un referral
                // viejo de cuando se anotó).
                try {
                    const pendingRef = readPendingReferral();
                    if (pendingRef) {
                        await supabase.rpc('register_referral', {
                            p_code: pendingRef,
                            p_referred_id: user.id
                        });
                        localStorage.removeItem('pending_referral_code');
                    }
                } catch (refErr) {
                    console.warn('[AuthPage] register_referral falló (no bloquea el login):', refErr);
                }

                // A network failure reading the profile must not redirect a driver
                // who entered through the Club to the passenger home. The Club RPC
                // decides authorization; this route never grants driver privileges.
                if (clubRoute) {
                    navigate(clubRoute, { replace: true });
                } else if (role === 'driver') {
                    navigate('/driver');
                } else {
                    navigate('/'); // Default to passenger
                }
            } else {
                // Register
                if (!fullName.trim()) {
                    throw new Error('Por favor ingresá tu nombre completo.');
                }
                if (!phone.trim()) {
                    throw new Error('Por favor ingresá tu número de teléfono.');
                }
                // Mandamos full_name + phone en raw_user_meta_data. Si tenés
                // un trigger handle_new_user en Supabase, puede copiarlos
                // directo a profiles. Igual los upserteamos manualmente
                // abajo para garantía.
                const { data: { user }, error } = await withTimeout(supabase.auth.signUp({
                    email,
                    password,
                    options: {
                        // Al confirmar el correo, Supabase redirige acá (página
                        // "cuenta confirmada" servida en higoapp.com). Debe
                        // estar en el allowlist de Redirect URLs del proyecto
                        // Supabase; si no, cae al Site URL. Evita el redirect a
                        // localhost por defecto.
                        emailRedirectTo: 'https://higoapp.com/cuenta-confirmada/',
                        data: {
                            full_name: fullName.trim(),
                            phone: phone.trim(),
                        },
                    },
                }));
                if (error) throw error;

                // Upsert al profile con los datos del registro. Si el user
                // necesita verificación por email, user puede ser null —
                // en ese caso confiamos en raw_user_meta_data + trigger
                // del lado DB, o el upsert ocurre en el primer login.
                if (user?.id) {
                    await supabase.from('profiles').upsert({
                        id: user.id,
                        full_name: fullName.trim(),
                        phone: phone.trim(),
                    }, { onConflict: 'id' });
                }

                // Si el usuario quedó autenticado y entró un código de referido,
                // lo registramos. Si requiere verificación por email, user puede
                // ser null; en ese caso lo guardamos con TTL de 24h para
                // procesarlo en el primer login válido.
                if (referralCode.trim()) {
                    if (user?.id) {
                        await supabase.rpc('register_referral', {
                            p_code: referralCode.trim().toUpperCase(),
                            p_referred_id: user.id
                        });
                    } else {
                        writePendingReferral(referralCode.trim().toUpperCase());
                    }
                }
                // Volver al login limpio: el formulario de registro cumplió su
                // función. Dejamos el email precargado (es con el que se va a
                // loguear) y limpiamos el resto para que al volver de confirmar
                // el correo lo espere la pantalla de iniciar sesión.
                setPassword('');
                setFullName('');
                setPhone('');
                setReferralCode('');
                setIsLogin(true);
                setMessage('¡Registro exitoso! Te enviamos un correo para confirmar tu cuenta. Confirmalo y luego iniciá sesión acá.');
            }
        } catch (error) {
            // H5.3 — mensaje friendly en español + reporte interno con
            // el original. setMessage(error.message) filtraba strings
            // crudas de Supabase (ej. constraint names).
            setMessage(friendlyError(error, 'No se pudo completar la operación. Probá de nuevo.', { source: 'AuthPage.handleAuth', isLogin: loginMode }));
            // Detalle crudo visible (nombre + mensaje + status si hay) para
            // diagnosticar fallas de login en dispositivos sin depuración USB.
            const parts = [error?.name, error?.status && `HTTP ${error.status}`, error?.message]
                .filter(Boolean).join(' · ');
            setDebugDetail(parts || String(error));
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen bg-gray-50 dark:bg-gradient-to-b dark:from-[#0A1330] dark:to-[#0d1836] flex flex-col justify-center py-12 sm:px-6 lg:px-8">
            <div className="sm:mx-auto sm:w-full sm:max-w-md">
                <div className="flex flex-col items-center">
                    <img src={isClubBrowserPortal(window.location) ? '/club/higo-icon.svg' : '/higo-icon.svg'} alt="Higo" className="w-16 h-16 rounded-2xl shadow-lg" />
                    <span className="mt-3 text-2xl font-extrabold tracking-tight text-gray-900 dark:text-white">Higo</span>
                    <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-blue-600 dark:text-blue-400">Tecnología en movilidad</span>
                </div>
                <h2 className="mt-7 text-center text-2xl font-bold text-gray-900 dark:text-white">
                    {clubRoute ? (clubTarget === 'beneficios' ? 'Higo Club · Conductores' : 'Higo Club · Aliados') : loginMode ? 'Bienvenido de vuelta' : 'Creá tu cuenta'}
                </h2>
                <p className="mt-1 text-center text-sm text-gray-500 dark:text-gray-400">
                    {clubRoute ? (clubTarget === 'beneficios' ? 'Ingresa con el correo y la contraseña de tu cuenta Higo Driver.' : 'Ingresa con la cuenta Higo autorizada para tu sede.') : loginMode ? 'Iniciá sesión para continuar' : 'Es rápido y solo toma un minuto'}
                </p>
                {clubRoute && <p role="note" className="mt-3 px-6 text-center text-xs text-gray-600 dark:text-gray-300">Higo utiliza una sesión por cuenta. Si ingresas desde otro dispositivo, la sesión anterior puede cerrarse. Hazlo cuando no estés atendiendo un viaje.</p>}
            </div>

            <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
                <div className="bg-white dark:bg-[#0f1a3a] py-8 px-4 shadow sm:rounded-lg sm:px-10 border border-gray-200 dark:border-gray-700">
                    <form className="space-y-6" onSubmit={handleAuth}>
                        {!loginMode && (
                            <>
                                <div>
                                    <label htmlFor="fullName" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                                        Nombre completo
                                    </label>
                                    <div className="mt-1">
                                        <input
                                            id="fullName"
                                            name="fullName"
                                            type="text"
                                            autoComplete="name"
                                            required
                                            placeholder="Ej: Juan Pérez"
                                            value={fullName}
                                            onChange={(e) => setFullName(e.target.value)}
                                            className="appearance-none block w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm bg-white dark:bg-[#16224a] text-gray-900 dark:text-white"
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label htmlFor="phone" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                                        Teléfono
                                    </label>
                                    <div className="mt-1">
                                        <input
                                            id="phone"
                                            name="phone"
                                            type="tel"
                                            autoComplete="tel"
                                            required
                                            placeholder="Ej: +58 412 1234567"
                                            value={phone}
                                            onChange={(e) => setPhone(e.target.value)}
                                            className="appearance-none block w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm bg-white dark:bg-[#16224a] text-gray-900 dark:text-white"
                                        />
                                    </div>
                                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                        El chofer lo verá para coordinar el viaje y soporte lo usa en caso de emergencia.
                                    </p>
                                </div>
                            </>
                        )}

                        <div>
                            <label htmlFor="email" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                                Correo electrónico
                            </label>
                            <div className="mt-1">
                                <input
                                    id="email"
                                    name="email"
                                    type="email"
                                    autoComplete="email"
                                    required
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    className="appearance-none block w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm bg-white dark:bg-[#16224a] text-gray-900 dark:text-white"
                                />
                            </div>
                        </div>

                        <div>
                            <label htmlFor="password" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                                Contraseña
                            </label>
                            <div className="mt-1 relative">
                                <input
                                    id="password"
                                    name="password"
                                    type={showPassword ? 'text' : 'password'}
                                    autoComplete="current-password"
                                    required
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    className="appearance-none block w-full px-3 py-2 pr-11 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm bg-white dark:bg-[#16224a] text-gray-900 dark:text-white"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword((v) => !v)}
                                    aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                                >
                                    <span className="material-symbols-outlined text-[20px]">
                                        {showPassword ? 'visibility_off' : 'visibility'}
                                    </span>
                                </button>
                            </div>
                        </div>

                        {!loginMode && (
                            <div>
                                <label htmlFor="referral" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                                    Código de referido <span className="text-gray-400 font-normal">(opcional)</span>
                                </label>
                                <div className="mt-1">
                                    <input
                                        id="referral"
                                        type="text"
                                        value={referralCode}
                                        onChange={(e) => setReferralCode(e.target.value.toUpperCase())}
                                        placeholder="Ej: ABC123"
                                        className="appearance-none block w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm bg-white dark:bg-[#16224a] text-gray-900 dark:text-white uppercase"
                                    />
                                </div>
                                <p className="text-xs text-gray-500 mt-1">Si alguien te invitó, ambos reciben $1 al primer viaje.</p>
                            </div>
                        )}

                        {message && (
                            <div className={`text-sm ${(message.includes('success') || message.includes('exitoso')) ? 'text-green-600 dark:text-green-400' : 'text-red-600'}`}>
                                {message}
                            </div>
                        )}
                        {debugDetail && (
                            <div className="text-[11px] leading-snug text-gray-400 dark:text-gray-500 break-all">
                                Detalle técnico: {debugDetail}
                            </div>
                        )}

                        <div>
                            <button
                                type="submit"
                                disabled={loading}
                                className="w-full flex justify-center py-3 px-4 rounded-xl text-base font-bold text-white bg-[#2563EB] hover:bg-[#1d4fd7] shadow-lg shadow-blue-600/25 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 transition-colors"
                            >
                                {loading ? 'Procesando...' : (loginMode ? 'Iniciar Sesión' : 'Registrarse')}
                            </button>
                            {/* H3.2 — link de password reset, visible solo en modo login */}
                            {loginMode && (
                                <div className="mt-3 text-center">
                                    <button
                                        type="button"
                                        onClick={() => { setResetEmail(email); setShowResetModal(true); }}
                                        className="text-sm text-blue-600 hover:text-blue-500 dark:text-blue-400 underline underline-offset-2"
                                    >
                                        ¿Olvidaste tu clave?
                                    </button>
                                </div>
                            )}
                            <LegalConsentText
                                actionLabel={loginMode ? 'Iniciar Sesión' : 'Registrarse'}
                                className="mt-4"
                            />
                        </div>
                    </form>

                    {/* H3.2 — modal de reset password */}
                    {showResetModal && (
                        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
                            <div className="bg-white dark:bg-[#0f1a3a] rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-gray-200 dark:border-gray-700">
                                <div className="flex items-center justify-between mb-4">
                                    <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                                        Restablecer clave
                                    </h3>
                                    <button
                                        onClick={() => setShowResetModal(false)}
                                        className="w-8 h-8 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center"
                                        aria-label="Cerrar"
                                    >
                                        <span className="material-symbols-outlined text-sm">close</span>
                                    </button>
                                </div>
                                <p className="text-sm text-gray-600 dark:text-gray-300 mb-4 leading-relaxed">
                                    Ingresá tu email y te enviaremos un enlace para que puedas crear una clave nueva.
                                </p>
                                <form onSubmit={handlePasswordReset}>
                                    <input
                                        type="email"
                                        required
                                        autoComplete="email"
                                        placeholder="tu@correo.com"
                                        value={resetEmail}
                                        onChange={(e) => setResetEmail(e.target.value)}
                                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 text-sm bg-white dark:bg-[#16224a] text-gray-900 dark:text-white mb-4"
                                    />
                                    <div className="flex gap-3">
                                        <button
                                            type="button"
                                            onClick={() => setShowResetModal(false)}
                                            disabled={resetSending}
                                            className="flex-1 py-2 px-4 rounded-md border border-gray-300 dark:border-gray-600 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
                                        >
                                            Cancelar
                                        </button>
                                        <button
                                            type="submit"
                                            disabled={resetSending || !resetEmail}
                                            className="flex-1 py-2 px-4 rounded-md text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
                                        >
                                            {resetSending ? 'Enviando…' : 'Enviar enlace'}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    )}

                    {!clubRoute && <div className="mt-6">
                        <div className="relative">
                            <div className="absolute inset-0 flex items-center">
                                <div className="w-full border-t border-gray-300 dark:border-gray-600" />
                            </div>
                            <div className="relative flex justify-center text-sm">
                                <span className="px-2 bg-white dark:bg-[#0f1a3a] text-gray-500">
                                    O
                                </span>
                            </div>
                        </div>

                        <div className="mt-6">
                            <button type="button"
                                onClick={() => setIsLogin(!isLogin)}
                                className="w-full flex justify-center py-2 px-4 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm text-sm font-medium text-gray-700 dark:text-gray-200 bg-white dark:bg-[#16224a] hover:bg-gray-50 dark:hover:bg-[#0A1330]"
                            >
                                {isLogin ? 'Crear nueva cuenta' : 'Iniciar sesión en cuenta existente'}
                            </button>
                        </div>
                    </div>}
                </div>
            </div>
        </div>
    );
};

export default AuthPage;

