import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { supabase } from '../services/supabase';
import { toast } from '../components/Toast';
import { clubAuthHash } from '../club/entry.mjs';

// Exactly the same account-session enforcement for mobility and Club web.
// Only the return-to-login destination differs for the browser-only portal.
export function useHigoSessionWatcher({ clubOnly = false, onNativeResume } = {}) {
  // --- GLOBAL SESSION LOCKING ---
  // Nota sobre threat model de localStorage.session_id:
  // Está en localStorage plaintext, no en sessionStorage. La razón es
  // intencional: sessionStorage se borra al cerrar la tab y forzaría
  // logout cada vez que el user reabre la app, además rompería
  // multi-tab (Tab 2 al cargar leería null y el realtime lo
  // expulsaría asumiendo que es "otro dispositivo").
  // El riesgo real de XSS está limitado: Supabase guarda su auth-token
  // en el MISMO localStorage; quien pueda leer session_id ya tiene el
  // token de auth (que es lo que da acceso real a la cuenta). Robar
  // session_id solo permite romper la detección de multi-device, no
  // escalar permisos. Migrar a Capacitor Preferences (encrypted en
  // Android EncryptedSharedPreferences / iOS Keychain) daría defensa
  // adicional en mobile, pero requiere recompilar el APK y queda para
  // una fase con bandwidth para coordinar el bump de versión nativa.
  useEffect(() => {
    let channel;
    let nativeListener;

    const checkSession = async () => {
      try {
        const path = window.location.hash.split('?')[0];
        if (path === '#/auth' || path === '#/admin' || path === '#/reset-password' || (clubOnly && path === '#/club/invitacion')) {
          return;
        }

        // Ventana de gracia post-login: AuthPage/AdminLoginPage acaban de
        // escribir session_id en localStorage pero la escritura remota en la
        // DB puede llegar desordenada o reintentándose en redes lentas.
        // Durante esta ventana NO expulsamos: evita el falso "Sesión no
        // autorizada" / "abierta en otro dispositivo" en el primer login
        // desde un equipo nuevo (race del login intermitente, 2026-07-23).
        const graceUntil = Number(localStorage.getItem('login_grace_until') || 0);
        if (graceUntil && Date.now() < graceUntil) {
          return;
        }

        // getSession() lee la sesión del cache LOCAL (sin llamada de red).
        // Antes usábamos getUser(), que golpea /auth/v1/user en CADA chequeo
        // (intervalo + visibilitychange + hashchange + resume nativo +
        // SIGNED_IN). En redes lentas esa avalancha de llamadas saturaba las
        // conexiones HTTP y competía con el propio login, agravando el
        // "conexión lenta o inestable". El único chequeo de red que queda es
        // el select del current_session_id, que es el que realmente
        // necesitamos para la sesión única.
        const { data: { session } } = await supabase.auth.getSession();
        const user = session?.user;
        if (!user) return;

        const { data: profile, error } = await supabase
          .from('profiles')
          .select('current_session_id')
          .eq('id', user.id)
          .single();

        if (error) {
          console.error('[SessionWatch] Error fetching profile:', error);
          if (error.code === 'PGRST116') {
            const newSessionId = self.crypto.randomUUID();
            localStorage.setItem('session_id', newSessionId);
            await supabase
              .from('profiles')
              .upsert({ id: user.id, current_session_id: newSessionId });
          }
          return;
        }

        const localSessionId = localStorage.getItem('session_id');
        const dbSessionId = profile?.current_session_id;

        if (!localSessionId) {
          if (!dbSessionId) {
            const newSessionId = self.crypto.randomUUID();
            localStorage.setItem('session_id', newSessionId);
            await supabase
              .from('profiles')
              .update({ current_session_id: newSessionId })
              .eq('id', user.id);
          } else {
            toast.error("⚠️ Sesión no autorizada. Por favor, inicia sesión de nuevo.");
            await supabase.auth.signOut();
            localStorage.removeItem('session_id');
            window.location.href = clubOnly ? clubAuthHash(window.location.hash) : '#/auth';
            window.location.reload();
          }
        } else {
          if (!dbSessionId) {
            await supabase
              .from('profiles')
              .update({ current_session_id: localSessionId })
              .eq('id', user.id);
          } else if (dbSessionId !== localSessionId) {
            toast.error("⚠️ Tu cuenta se ha abierto en otro dispositivo. Se cerrará la sesión en este equipo.");
            await supabase.auth.signOut();
            localStorage.removeItem('session_id');
            window.location.href = clubOnly ? clubAuthHash(window.location.hash) : '#/auth';
            window.location.reload();
          }
        }
      } catch (err) {
        console.error('[SessionWatch] Error checking session:', err);
      }
    };

    const teardown = () => {
      if (channel) {
        supabase.removeChannel(channel);
        channel = null;
      }
    };

    const setupSessionWatcher = async () => {
      teardown();
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) return;

      // 1. Comprobación estática inicial al arrancar
      await checkSession();

      // 2. Suscripción a cambios Postgres en tiempo real
      channel = supabase
        .channel(`global_session:${user.id}`)
        .on('postgres_changes', {
          event: 'UPDATE',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${user.id}`
        }, (payload) => {
          const path = window.location.hash.split('?')[0];
          if (path === '#/auth' || path === '#/admin' || path === '#/reset-password' || (clubOnly && path === '#/club/invitacion')) {
            return;
          }

          // Misma ventana de gracia que checkSession: durante el login no
          // expulsamos por un UPDATE en vuelo de la propia secuencia de login.
          const graceUntil = Number(localStorage.getItem('login_grace_until') || 0);
          if (graceUntil && Date.now() < graceUntil) {
            return;
          }

          const dbSessionId = payload.new.current_session_id;
          const localSessionId = localStorage.getItem('session_id');

          if (dbSessionId && localSessionId && dbSessionId !== localSessionId) {
            toast.error("⚠️ Tu cuenta se ha abierto en otro dispositivo. Se cerrará la sesión en este equipo.");
            supabase.auth.signOut().then(() => {
              localStorage.removeItem('session_id');
              window.location.href = clubOnly ? clubAuthHash(window.location.hash) : '#/auth';
              window.location.reload();
            });
          }
        })
        .subscribe();
    };

    setupSessionWatcher();

    // Re-setup tras SIGNED_IN — el useEffect inicial corre cuando el user
    // aun no esta cargado (sesion null en el bootstrap), asi que sin esto
    // el watcher no se arma despues del login y la segunda sesion no
    // expulsa a la primera.
    const { data: authSub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        setupSessionWatcher();
      } else if (event === 'SIGNED_OUT') {
        teardown();
      }
    });

    // 3. Listener para visibilidad web (cambios de tab / desenfoque)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkSession();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // 4. Listener para cambios de ruta en HashRouter (navegación activa)
    window.addEventListener('hashchange', checkSession);

    // 5. Comprobación periódica proactiva cada 30 segundos. Antes eran 10s;
    // con getUser() eso eran ~6 llamadas de red por minuto solo del watcher,
    // que en redes lentas competían con el login. Con getSession() (cache
    // local) el chequeo es barato, y 30s es más que suficiente para detectar
    // el login en otro dispositivo (además del canal realtime, que es
    // instantáneo).
    const periodicTimer = setInterval(checkSession, 30000);

    // 6. Listener para reanudación nativa desde segundo plano (Capacitor)
    const setupNativeResume = async () => {
      if (!clubOnly && Capacitor.isNativePlatform()) {
        try {
          nativeListener = await CapacitorApp.addListener('appStateChange', ({ isActive }) => {
            if (isActive) {
              checkSession();
              onNativeResume?.();
            }
          });
        } catch (e) {
          console.warn('[SessionWatch] App plugin listener not available:', e);
        }
      }
    };
    setupNativeResume();

    return () => {
      authSub?.subscription?.unsubscribe?.();
      teardown();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('hashchange', checkSession);
      clearInterval(periodicTimer);
      if (nativeListener) {
        nativeListener.remove();
      }
    };
  }, [clubOnly, onNativeResume]);
}

