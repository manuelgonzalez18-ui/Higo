import React, { Suspense, lazy } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import AdminGuard from './components/AdminGuard';
import ChatWidget from './components/ChatWidget';
import SupportChatWidget from './components/SupportChatWidget';
// import ErrorBoundary from './components/ErrorBoundary'; // disabled — debugging blank screen
// import OfflineBanner from './components/OfflineBanner'; // disabled — debugging blank screen
import './index.css';         // Ensure Tailwind/global CSS is imported

// ─── Páginas: lazy split ─────────────────────────────────────────────
// Cada page se carga on-demand cuando el usuario llega a su ruta. El
// chunk se hashea (ver vite.config.js: chunkFileNames con [hash]) así
// no hay riesgo de stale chunk vs index.js nuevo durante el deploy.
// Para el shell del que ya están en el bundle main (ChatWidget,
// SupportChatWidget, AdminGuard) seguimos con import estático porque
// se renderizan globalmente, no por ruta.
const RequestRidePage         = lazy(() => import('./pages/RequestRidePage'));
const ScheduleRidePage        = lazy(() => import('./pages/ScheduleRidePage'));
const ConfirmTripPage         = lazy(() => import('./pages/ConfirmTripPage'));
const DriverDashboard         = lazy(() => import('./pages/DriverDashboard'));
const DriverStatsPage         = lazy(() => import('./pages/DriverStatsPage'));
const DriverOnboardingPage    = lazy(() => import('./pages/DriverOnboardingPage'));
const RideStatusPage          = lazy(() => import('./pages/RideStatusPage'));
const AdminDriversPage        = lazy(() => import('./pages/AdminDriversPage'));
const AdminDriverApplicationsPage = lazy(() => import('./pages/AdminDriverApplicationsPage'));
const AdminUsersPage          = lazy(() => import('./pages/AdminUsersPage'));
const AdminPricingPage        = lazy(() => import('./pages/AdminPricingPage'));
const AdminPromoCodesPage     = lazy(() => import('./pages/AdminPromoCodesPage'));
const AdminDisputesPage       = lazy(() => import('./pages/AdminDisputesPage'));
const AdminLoginPage          = lazy(() => import('./pages/AdminLoginPage'));
const AdminDashboardPage      = lazy(() => import('./pages/AdminDashboardPage'));
const AdminAnalyticsPage      = lazy(() => import('./pages/AdminAnalyticsPage'));
const AdminMunicipalRevenuePage = lazy(() => import('./pages/AdminMunicipalRevenuePage'));
const AdminRidesPage        = lazy(() => import('./pages/AdminRidesPage'));
const AdminZonesPage          = lazy(() => import('./pages/AdminZonesPage'));
const AdminFraudPage          = lazy(() => import('./pages/AdminFraudPage'));
const AdminDeliveriesPage     = lazy(() => import('./pages/AdminDeliveriesPage'));
const DeliveryReceiptPage     = lazy(() => import('./pages/DeliveryReceiptPage'));
const AdminSupportPage        = lazy(() => import('./pages/AdminSupportPage'));
const AdminSupportStatsPage   = lazy(() => import('./pages/AdminSupportStatsPage'));
const AdminShopPage           = lazy(() => import('./pages/AdminShopPage'));
const DriverLandingPage       = lazy(() => import('./pages/DriverLandingPage'));
const HigoPayPage             = lazy(() => import('./pages/HigoPayPage'));
const RideHistoryPage         = lazy(() => import('./pages/RideHistoryPage'));
const OnboardingPage          = lazy(() => import('./pages/OnboardingPage'));
const AuthPage                = lazy(() => import('./pages/AuthPage'));
const ResetPasswordPage       = lazy(() => import('./pages/ResetPasswordPage'));
const TermsOfDeliveryPage     = lazy(() => import('./pages/TermsOfDeliveryPage'));
const PrivacyPage             = lazy(() => import('./pages/PrivacyPage'));
const PublicTrackingPage      = lazy(() => import('./pages/PublicTrackingPage'));

// Anexo C / M1 — sandbox de Mapbox solo en dev. En producción el chunk
// no se carga porque la ruta no se monta (gate import.meta.env.DEV abajo).
const MapboxSandbox           = lazy(() => import('./components/_dev/MapboxSandbox'));

// ─── Higo Shop: lazy module imports ──────────────────────────────────
// SHOP_ENABLED (bandera de build): el APK de Play Store se compila con
// VITE_SHOP_ENABLED=false mientras el módulo Shop se termina de pulir —
// con la bandera apagada las rutas no se registran y Rollup ni siquiera
// genera los chunks del Shop (los ternarios de abajo quedan en la rama
// null tras el define de Vite). La web se buildea sin la variable →
// default encendido, sin cambios.
const SHOP_ENABLED = import.meta.env.VITE_SHOP_ENABLED !== 'false';

const ShopMarketplaceHome   = SHOP_ENABLED ? lazy(() => import('./features/marketplace/pages/MarketplaceHome.jsx').then((m) => ({ default: m.MarketplaceHome }))) : null;
const ShopSearchMap         = SHOP_ENABLED ? lazy(() => import('./features/marketplace/pages/SearchMap.jsx').then((m) => ({ default: m.SearchMap }))) : null;
const ShopStoreView         = SHOP_ENABLED ? lazy(() => import('./features/marketplace/pages/StoreView.jsx').then((m) => ({ default: m.StoreView }))) : null;
const ShopCartPage          = SHOP_ENABLED ? lazy(() => import('./features/cart/pages/CartPage.jsx').then((m) => ({ default: m.CartPage }))) : null;
const ShopCheckoutPage      = SHOP_ENABLED ? lazy(() => import('./features/checkout/pages/CheckoutPage.jsx').then((m) => ({ default: m.CheckoutPage }))) : null;
const ShopOrdersPage        = SHOP_ENABLED ? lazy(() => import('./features/orders/pages/OrdersPage.jsx').then((m) => ({ default: m.OrdersPage }))) : null;
const ShopOrderDetailPage   = SHOP_ENABLED ? lazy(() => import('./features/orders/pages/OrderDetailPage.jsx').then((m) => ({ default: m.OrderDetailPage }))) : null;
const ShopProfilePage       = SHOP_ENABLED ? lazy(() => import('./features/profile/pages/ProfilePage.jsx').then((m) => ({ default: m.ProfilePage }))) : null;
const ShopMerchantDashboard = SHOP_ENABLED ? lazy(() => import('./features/merchant/pages/MerchantDashboard.jsx').then((m) => ({ default: m.MerchantDashboard }))) : null;
const ShopDriverDashboard   = SHOP_ENABLED ? lazy(() => import('./features/driver/pages/DriverDashboard.jsx').then((m) => ({ default: m.DriverDashboard }))) : null;
const ShopAppShell          = SHOP_ENABLED ? lazy(() => import('./components/shop/layout/AppShell.jsx').then((m) => ({ default: m.AppShell }))) : null;

import { useAuthStore } from './stores/shop/useAuthStore.js';
import { GoogleMapsProvider } from './components/shop/maps/MapView.jsx';

function ShopHomeSelector() {
  const role = useAuthStore((s) => s.role);
  if (role === 'merchant') return <ShopMerchantDashboard />;
  if (role === 'driver') return <ShopDriverDashboard />;
  return <ShopMarketplaceHome />;
}

import { useEffect, useState } from 'react';
import { initGlobalAudio } from './services/notificationService';
import { ensureFcmRegistration, subscribeForegroundMessages } from './services/pushNotifications';
import { getDirectedRideOfferForRide } from './services/rideApi';
import DriverRequestCard from './components/DriverRequestCard';
import { supabase } from './services/supabase';
import { readSessionProfile, homeMode } from './utils/sessionProfile.mjs';
import { readWithDeadline, unwrapRead } from './utils/readWithDeadline.mjs';
import { useGeolocation } from './hooks/useGeolocation';
import LocationDisclosure from './components/LocationDisclosure';
import { ToastProvider, toast } from './components/Toast';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';

// Rutas donde NO chequeamos onboarding (sino entraríamos en loop o
// gateamos a usuarios que no son pasajeros).
const ONBOARDING_SKIP_PREFIXES = [
    '/onboarding', '/auth',
    '/admin', '/driver',
    '/reset-password',
];

// Gate del onboarding del pasajero (Fase 9 D.P1). Vive DENTRO del
// HashRouter para poder usar useNavigate y reaccionar a cambios de
// ubicación. Si:
//   1. Hay user logueado y
//   2. profile.role === 'passenger' y
//   3. user_preferences.onboarded_at IS NULL y
//   4. la ruta actual NO está en ONBOARDING_SKIP_PREFIXES
// → navigate('/onboarding', { replace: true }).
//
// Se ejecuta al mount + en cada cambio de location (cuando navegan)
// + en cada auth state change (login fresh). El check es barato
// (1-2 queries cacheables) y se evita re-disparar si ya estamos en
// onboarding.
const OnboardingGate = ({ homeUserId = null }) => {
    const navigate = useNavigate();
    const location = useLocation();
    React.useEffect(() => {
        let cancelled = false;
        const skip = ONBOARDING_SKIP_PREFIXES.some(p => location.pathname.startsWith(p));
        // RootHome resolves the role first; do not race its driver redirect.
        if (skip || (location.pathname === '/' && !homeUserId)) return;
        (async () => {
            try {
                let userId = homeUserId;
                if (!userId) {
                    const identity = await readSessionProfile(supabase);
                    if (cancelled || identity.profile?.role !== 'passenger') return;
                    userId = identity.user.id;
                }
                const prefs = unwrapRead(await readWithDeadline(signal => supabase
                    .from('user_preferences')
                    .select('onboarded_at')
                    .eq('user_id', userId)
                    .maybeSingle()
                    .abortSignal(signal)));
                if (!cancelled && prefs && !prefs.onboarded_at) {
                    navigate('/onboarding', { replace: true });
                }
            } catch {
                // Optional passenger onboarding must not redirect on a failed read.
            }
        })();
        return () => { cancelled = true; };
    }, [location.pathname, navigate, homeUserId]);
    return null;
};

// Only the root route resolves the initial profile. Explicit routes (active
// ride, driver stats, payment, admin and reset-password) keep their own guards.
const RootHome = () => {
    const [identity, setIdentity] = useState(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const driverSite = window.location.hostname.includes('higodriver.com');

    useEffect(() => {
        let disposed = false;
        let version = 0;
        let observedUserId;
        const resolve = async () => {
            const current = ++version;
            try {
                const result = await readSessionProfile(supabase);
                if (disposed || current !== version) return;
                observedUserId = result.user?.id ?? null;
                setIdentity(result);
                setFailed(false);
            } catch {
                if (!disposed && current === version) setFailed(true);
            }
        };
        void resolve();
        const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
            if (disposed) return;
            if (event === 'SIGNED_OUT') {
                version++;
                observedUserId = null;
                setIdentity({ user: null, profile: null });
                setFailed(false);
            } else if (event === 'SIGNED_IN' && session?.user?.id && session.user.id !== observedUserId) {
                observedUserId = session.user.id;
                setIdentity(null);
                setFailed(false);
                void resolve();
            }
        });
        return () => { disposed = true; version++; authSub?.subscription?.unsubscribe(); };
    }, [attempt]);

    if (failed) return (
        <div className="min-h-screen bg-[#0F1014] text-white flex flex-col items-center justify-center gap-4 px-6 text-center">
            <p className="text-lg font-bold">No pudimos verificar tu perfil</p>
            <p className="text-sm text-gray-400">Comprueba tu conexión y vuelve a intentar.</p>
            <button type="button" onClick={() => { setFailed(false); setIdentity(null); setAttempt(value => value + 1); }} className="px-6 py-3 rounded-xl bg-blue-600 font-bold">Reintentar</button>
        </div>
    );
    if (!identity) return (
        <div role="status" className="min-h-screen bg-[#0F1014] text-white flex items-center justify-center">
            Abriendo Higo…
        </div>
    );
    const mode = homeMode(identity, driverSite);
    if (mode === 'driver') return <Navigate to="/driver" replace />;
    if (mode === 'driver-landing') return <DriverLandingPage />;
    return <>
        {identity.profile?.role === 'passenger' && <OnboardingGate homeUserId={identity.user.id} />}
        <RequestRidePage currentUser={identity.user} />
    </>;
};


const NativeRideDeepLinkHandler = () => {
    const navigate = useNavigate();

    useEffect(() => {
        if (!Capacitor.isNativePlatform()) return undefined;

        let listener = null;
        let disposed = false;
        const openRide = (url) => {
            if (!url || !url.startsWith('higo://ride')) return;
            try {
                const parsed = new URL(url);
                const rideId = parsed.searchParams.get('rideId');
                if (rideId) navigate(`/ride/${rideId}`);
            } catch (error) {
                console.warn('[ride-status-push] invalid deep link:', error);
            }
        };

        void (async () => {
            listener = await CapacitorApp.addListener('appUrlOpen', ({ url }) => openRide(url));
            const launch = await CapacitorApp.getLaunchUrl();
            if (launch?.url) openRide(launch.url);
            if (disposed) listener?.remove?.();
        })();

        return () => {
            disposed = true;
            listener?.remove?.();
        };
    }, [navigate]);

    return null;
};

const App = () => {
  const { showDisclosure, handleAcceptDisclosure } = useGeolocation();
  const [incomingRequest, setIncomingRequest] = useState(null);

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
        if (path === '#/auth' || path === '#/admin' || path === '#/reset-password') {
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
            window.location.href = '#/auth';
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
            window.location.href = '#/auth';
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
          if (path === '#/auth' || path === '#/admin' || path === '#/reset-password') {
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
              window.location.href = '#/auth';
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
      if (Capacitor.isNativePlatform()) {
        try {
          nativeListener = await CapacitorApp.addListener('appStateChange', ({ isActive }) => {
            if (isActive) {
              checkSession();
              ensureFcmRegistration();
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
  }, []);

  // App Links (https://higoapp.com/...): cuando el enlace del correo
  // (reset de clave, confirmación de cuenta) abre la app nativa, hay que
  // llevar la URL entrante a la ruta del HashRouter. Sin esto la app
  // abre en la home y el token del enlace se pierde.
  // Los deep links higo:// (aceptar viaje) NO pasan por acá: los maneja
  // DriverDashboard con su propio listener.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const routeFromUrl = ({ url }) => {
      if (!url || !url.startsWith('https://')) return;
      try {
        const u = new URL(url);
        if (u.hostname !== 'higoapp.com' && u.hostname !== 'www.higoapp.com') return;
        // .../#/reset-password?token_hash=... → navegar a esa ruta hash.
        const hashIdx = url.indexOf('#');
        if (hashIdx !== -1 && url[hashIdx + 1] === '/') {
          window.location.hash = url.slice(hashIdx);
          return;
        }
        // Página estática de confirmación → a login con aviso.
        if (u.pathname.startsWith('/cuenta-confirmada')) {
          toast.success('¡Cuenta confirmada! Ya podés iniciar sesión.');
          window.location.hash = '#/auth';
        }
      } catch { /* URL inválida: ignorar */ }
    };

    let sub;
    (async () => {
      try {
        sub = await CapacitorApp.addListener('appUrlOpen', routeFromUrl);
        const launch = await CapacitorApp.getLaunchUrl();
        if (launch?.url) routeFromUrl(launch);
      } catch (e) {
        console.warn('[AppLinks] listener not available:', e);
      }
    })();

    return () => { sub?.remove?.(); };
  }, []);

  useEffect(() => {
    initGlobalAudio(); // Unlock audio context on first interaction

    // Registrá el FCM token al cargar la app y cada vez que cambia el auth
    // (login → tenemos UID para guardar el token; logout → limpiar caché).
    ensureFcmRegistration();
    const { data: authSub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        ensureFcmRegistration();
      }
    });

    const unsub = subscribeForegroundMessages((payload) => {
      const { title } = payload.notification || {};
      const data = payload.data || {};
      const isRideRequest = data.type === 'ride_request'
        || title?.includes('Nuevo Viaje')
        || title?.includes('Request');

      if (isRideRequest) {
        const rideId = data.rideId || data.ride_id || data.id || null;
        if (!rideId || window.location.hash.startsWith('#/driver')) return;

        void (async () => {
          try {
            const offer = await getDirectedRideOfferForRide(rideId);
            if (!offer) {
              console.warn('[ride-push] ignored stale or non-directed offer:', rideId);
              return;
            }

            setIncomingRequest({
              price: offer.price ?? offer.estimated_price ?? data.price ?? '1.5',
              distance: offer.distanceKm ?? data.distance ?? '',
              duration: data.duration || '',
              pickupLocation: offer.pickup ?? offer.pickup_address ?? data.pickupLocation ?? 'Ubicación del pasajero',
              pickupAddress: offer.pickup_address ?? data.pickupAddress ?? '',
              dropoffLocation: offer.dropoff ?? offer.dropoff_address ?? data.dropoffLocation ?? 'Destino',
              dropoffAddress: offer.dropoff_address ?? data.dropoffAddress ?? '',
              ...data,
              ...offer,
            });
            if (navigator.vibrate) navigator.vibrate([500, 200, 500, 200, 500]);
          } catch (error) {
            console.warn('[ride-push] directed-offer validation failed:', error);
          }
        })();
      } else if (title && navigator.vibrate) {
        navigator.vibrate([200, 100, 200]);
      }
    });

    return () => {
      authSub?.subscription?.unsubscribe?.();
      if (typeof unsub === 'function') unsub();
    };
  }, []);

  const handleAcceptRequest = () => {
    setIncomingRequest(null);
  };

  const handleDeclineRequest = () => {
    setIncomingRequest(null);
  };

  return (
    <ToastProvider>
    <HashRouter>
      <NativeRideDeepLinkHandler />
      <OnboardingGate />
      {/* Suspense fallback mientras se carga el chunk de la ruta. */}
      <Suspense fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#0F1014]">
          <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }>
      <Routes>
        <Route path="/" element={<RootHome />} />
        <Route path="/auth" element={<AuthPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/schedule" element={<ScheduleRidePage />} />
        <Route path="/confirm" element={<ConfirmTripPage />} />
        <Route path="/driver" element={<DriverDashboard />} />
        <Route path="/driver/stats" element={<DriverStatsPage />} />
        <Route path="/driver/onboarding" element={<DriverOnboardingPage />} />
        <Route path="/higo-pay" element={<HigoPayPage />} />
        <Route path="/history" element={<RideHistoryPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/ride/:id" element={<RideStatusPage />} />
        <Route path="/admin" element={<AdminLoginPage />} />
        <Route path="/admin/dashboard" element={<AdminGuard><AdminDashboardPage /></AdminGuard>} />
        <Route path="/admin/driver-applications" element={<AdminGuard><AdminDriverApplicationsPage /></AdminGuard>} />
        <Route path="/admin/drivers" element={<AdminGuard><AdminDriversPage /></AdminGuard>} />
        <Route path="/admin/users" element={<AdminGuard><AdminUsersPage /></AdminGuard>} />
        <Route path="/admin/pricing" element={<AdminGuard><AdminPricingPage /></AdminGuard>} />
        <Route path="/admin/promos" element={<AdminGuard><AdminPromoCodesPage /></AdminGuard>} />
        <Route path="/admin/disputes" element={<AdminGuard><AdminDisputesPage /></AdminGuard>} />
        <Route path="/admin/analytics" element={<AdminGuard><AdminAnalyticsPage /></AdminGuard>} />
        <Route path="/admin/municipal-revenue" element={<AdminGuard><AdminMunicipalRevenuePage /></AdminGuard>} />
        <Route path="/admin/rides" element={<AdminGuard><AdminRidesPage /></AdminGuard>} />
        <Route path="/admin/zones" element={<AdminGuard><AdminZonesPage /></AdminGuard>} />
        <Route path="/admin/fraud" element={<AdminGuard><AdminFraudPage /></AdminGuard>} />
        <Route path="/admin/deliveries" element={<AdminGuard><AdminDeliveriesPage /></AdminGuard>} />
        <Route path="/admin/shop" element={<AdminGuard><AdminShopPage /></AdminGuard>} />
        <Route path="/admin/support" element={<AdminGuard><AdminSupportPage /></AdminGuard>} />
        <Route path="/admin/support/stats" element={<AdminGuard><AdminSupportStatsPage /></AdminGuard>} />
        <Route path="/join" element={<DriverLandingPage />} />

        {/* Módulo Higo Shop (solo si la bandera de build lo habilita) */}
        {SHOP_ENABLED ? (
          <Route path="/shop" element={<GoogleMapsProvider><ShopAppShell /></GoogleMapsProvider>}>
            <Route index element={<ShopHomeSelector />} />
            <Route path="search" element={<ShopSearchMap />} />
            <Route path="store/:storeId" element={<ShopStoreView />} />
            <Route path="cart" element={<ShopCartPage />} />
            <Route path="checkout/:storeId" element={<ShopCheckoutPage />} />
            <Route path="orders" element={<ShopOrdersPage />} />
            <Route path="orders/:orderId" element={<ShopOrderDetailPage />} />
            <Route path="profile" element={<ShopProfilePage />} />
          </Route>
        ) : (
          <Route path="/shop/*" element={<Navigate to="/" replace />} />
        )}

        <Route path="/terms" element={<TermsOfDeliveryPage />} />
        <Route path="/terms/envios" element={<TermsOfDeliveryPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/track/:token" element={<PublicTrackingPage />} />
        <Route path="/delivery/:rideId/receipt" element={<DeliveryReceiptPage />} />
        {import.meta.env.DEV && (
          <Route path="/sandbox-mapbox" element={<MapboxSandbox />} />
        )}
      </Routes>
      </Suspense>
      <ChatWidget />
      <SupportChatWidget />

      {showDisclosure && <LocationDisclosure onAccept={handleAcceptDisclosure} />}

      {/* Driver Request Overlay */}
      <DriverRequestCard
        isVisible={!!incomingRequest}
        request={incomingRequest}
        onAccept={handleAcceptRequest}
        onDecline={handleDeclineRequest}
      />


    </HashRouter>
    </ToastProvider>
  );
};

export default App;
