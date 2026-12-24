import React, { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../services/supabase';
import { readSessionProfile } from '../utils/sessionProfile.mjs';
import { acceptRide as acceptRideRequest, areDirectedRideOffersEnabled, listDirectedRideOffers } from '../services/rideApi';
import { FEATURES } from '../config/features';
import { useNavigate } from 'react-router-dom';
import InteractiveMap, { supportsDriverNavigationPreview } from '../components/InteractiveMap';
import { useDriverMembership } from '../hooks/useDriverMembership';
import { useBackgroundLocation } from '../hooks/useBackgroundLocation';
import { useDriverActiveTrip } from '../hooks/useDriverActiveTrip';
import { useVoiceNavigation } from '../hooks/useVoiceNavigation';
import { navigationArrivalPrompt, previewVoicePrompt, resolveDriverNavigationMode } from '../utils/driverNavigationPreview';

// Modular overlays
import IncomingRequestCard from '../components/driver/IncomingRequestCard';
import PaymentReceiptModal from '../components/driver/PaymentReceiptModal';
import TripInfoPanel from '../components/driver/TripInfoPanel';
import DeliveryPodCapture from '../components/DeliveryPodCapture';
import { toast } from '../components/Toast';
import ErrorBoundary from '../components/ErrorBoundary';

// Utilities
import { getDistanceFromLatLonInKm } from '../utils/geoUtils';
import { hasActiveDirectedRideOffer, isDriverRideRequestAvailable } from '../utils/driverRideOffer';
import { LocalNotifications } from '@capacitor/local-notifications';
import { speakOperationalMessage, startLoopingRequestAlert, stopLoopingRequestAlert } from '../services/notificationService';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

// H2.3 — la clase ErrorBoundary que vivía inline acá se extrajo a
// src/components/ErrorBoundary.jsx para reusarla globalmente desde
// App.jsx. DriverDashboard sigue envuelto en ella (SafeDriverDashboard
// más abajo) pero ahora consume la versión generalizada que reporta
// a public.client_errors.

const DriverDashboard = () => {
    const navigate = useNavigate();
    const [isOnline, setIsOnline] = useState(false);
    const [requests, setRequests] = useState([]);
    const [profile, setProfile] = useState(null);
    const [loading, setLoading] = useState(true);
    const [profileLoadError, setProfileLoadError] = useState(false);
    const [profileLoadAttempt, setProfileLoadAttempt] = useState(0);
    const [qrControlContainer, setQrControlContainer] = useState(null);
    const [subscriptionStatus, setSubscriptionStatus] = useState('DISCONNECTED');
    const membershipNotifiedRef = useRef(false);
    const announcedRequestKeysRef = useRef(new Set());

    const { daysLeft: membershipDaysLeft, severity: membershipSeverity } = useDriverMembership(profile?.id);

    // Active Trip Hook orchestration
    const {
        activeRide,
        setActiveRide,
        navStep,
        arrivalTime,
        waitElapsedSec,
        waitFee,
        completing,
        showPaymentQR,
        setShowPaymentQR,
        podRequired,
        setPodRequired,
        showCodConfirm,
        setShowCodConfirm,
        instruction,
        navInfo,
        setNavInfo,
        voiceEnabled,
        setVoiceEnabled,
        speak,
        handleAcceptRide,
        handleMarkArrival,
        handleCompleteStep,
        confirmDriverPayment,
        handleQRClosed,
        closeRide
    } = useDriverActiveTrip(profile, navigate, setRequests);

    // Notification of membership expiration (Web Notification API)
    useEffect(() => {
        if (membershipDaysLeft === null || membershipDaysLeft > 7 || membershipNotifiedRef.current) return;
        membershipNotifiedRef.current = true;

        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            const title = membershipDaysLeft <= 0
                ? 'Tu membresía Higo venció'
                : membershipDaysLeft === 1
                ? 'Tu membresía Higo vence mañana'
                : `Tu membresía Higo vence en ${membershipDaysLeft} días`;

            // Chrome en Android prohíbe `new Notification()` en páginas web
            // (tira "Illegal constructor"; solo lo permite vía Service
            // Worker) → crasheaba el dashboard entero al entrar como driver
            // desde el navegador del teléfono. try/catch: si no se puede,
            // seguimos sin notificación — el banner de vencimiento del
            // dashboard ya comunica lo mismo.
            try {
                const n = new Notification(title, {
                    body: 'Abrí Higo Pay para renovarla y seguir activo.',
                    icon: '/higo-icon.svg',
                    tag: 'membership-expiry',
                    renotify: false,
                });
                n.onclick = () => {
                    window.focus();
                    window.location.hash = '/higo-pay';
                    n.close();
                };
            } catch {
                // Mobile web: constructor no soportado — omitir sin romper.
            }
        }
    }, [membershipDaysLeft]);

    // Immediate in-app alert plus native banner. Operational TTS does not
    // depend on the optional turn-by-turn navigation voice setting.
    const notifyNewRequest = useCallback(async (ride) => {
        if (navigator.vibrate) navigator.vibrate([1000, 500, 1000, 500, 1000]);
        void speakOperationalMessage('Nueva solicitud de viaje disponible');
        startLoopingRequestAlert();

        try {
            let distText = '';
            if (lastLocationRef.current && ride.pickup_lat) {
                const dist = getDistanceFromLatLonInKm(
                    lastLocationRef.current.latitude, lastLocationRef.current.longitude,
                    ride.pickup_lat, ride.pickup_lng
                );
                distText = ` | ${dist.toFixed(1)} km`;
            }

            await LocalNotifications.schedule({
                notifications: [
                    {
                        title: '🚗 ¡Nueva solicitud Higo!',
                        body: `$${ride.price} - ${ride.dropoff}${distText}`,
                        id: Math.floor(Date.now() % 2147483647),
                        schedule: { at: new Date(Date.now() + 10) },
                        channelId: 'higo_rides_v13_immediate',
                        actionTypeId: 'RIDE_REQUEST_ACTIONS',
                        extra: { rideId: ride.id, offerId: ride.offerId || ride.offer_id || null },
                        visibility: 1,
                        priority: 2,
                        sound: 'alert_sound.wav'
                    }
                ]
            });
        } catch (error) {
            console.error('Local Notification fail:', error);
        }
    }, []);

    // Handle parsing & filtering of requests
    const processRequests = useCallback((incomingRides, replace = false, requireDirectedOffer = false) => {
        if (!profile || activeRide) return;

        const newRides = incomingRides.map(ride => {
            let dInfo = ride.delivery_info;
            if (typeof dInfo === 'string') {
                try { dInfo = JSON.parse(dInfo); } catch (e) { console.error("Error parsing delivery_info", e); }
            }

            let deliveryInstructions = null;
            if (dInfo && typeof dInfo === 'object') {
                deliveryInstructions = dInfo.destInstructions || dInfo.instructions || dInfo.description;
            } else if (ride.delivery_instructions) {
                deliveryInstructions = ride.delivery_instructions;
            }

            return {
                ...ride,
                delivery_info: dInfo,
                instructions: deliveryInstructions,
                delivery_instructions: deliveryInstructions
            };
        });

        let driverVehicleType = profile.vehicle_type ? profile.vehicle_type.toLowerCase() : 'standard';
        if (driverVehicleType === 'carro' || driverVehicleType === 'auto') driverVehicleType = 'standard';
        if (driverVehicleType === 'camioneta') driverVehicleType = 'van';

        const checkRide = (ride) => {
            const isAvailable = requireDirectedOffer
                ? hasActiveDirectedRideOffer(ride)
                : isDriverRideRequestAvailable(ride);
            if (!isAvailable) return false;

            const rideType = ride.ride_type ? ride.ride_type.toLowerCase() : 'standard';

            let isMatch = false;
            if (driverVehicleType === 'moto' && rideType === 'moto') isMatch = true;
            else if ((driverVehicleType === 'van' || driverVehicleType === 'camioneta') && rideType === 'van') isMatch = true;
            else if (driverVehicleType === 'standard' && (rideType === 'standard' || rideType === 'car')) isMatch = true;

            if (!isMatch) return false;
            if (!ride.pickup_lat) return true;

            if (lastLocationRef.current) {
                const dist = getDistanceFromLatLonInKm(
                    lastLocationRef.current.latitude,
                    lastLocationRef.current.longitude,
                    ride.pickup_lat,
                    ride.pickup_lng
                );
                return dist <= 10;
            }
            return true;
        };

        const filtered = newRides.filter(checkRide);

        const requestAlertKey = (ride) => {
            const offerId = ride.offerId ?? ride.offer_id ?? null;
            return offerId == null ? `ride:${ride.id}` : `offer:${offerId}`;
        };
        const unseenRequests = filtered.filter(
            (ride) => !announcedRequestKeysRef.current.has(requestAlertKey(ride)),
        );
        filtered.forEach((ride) => announcedRequestKeysRef.current.add(requestAlertKey(ride)));

        setRequests(prev => {
            if (replace) return filtered;
            const combined = [...filtered, ...prev];
            const unique = Array.from(new Map(combined.map(item => [item.id, item])).values());
            return unique.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        });

        if (unseenRequests.length > 0) {
            LocalNotifications.checkPermissions().then(status => {
                if (status.display !== 'granted') void LocalNotifications.requestPermissions();
            });
            void notifyNewRequest(unseenRequests[0]);
        }
    }, [profile, activeRide, notifyNewRequest]);

    const { navigationStyle, navigationPreview } = resolveDriverNavigationMode({
        enabled: FEATURES.driverNavigationPreview,
        supportsPreview: supportsDriverNavigationPreview,
        activeRide,
        navStep,
    });
    // Geolocation Hook orchestration
    const {
        currentLoc,
        heading,
        lastSentTimeRef,
        lastLocationRef
    } = useBackgroundLocation(profile, isOnline, activeRide, processRequests, navigationPreview && !showPaymentQR);

    const navigationTarget = activeRide && navStep === 1
        ? { lat: activeRide.pickup_lat, lng: activeRide.pickup_lng }
        : activeRide && navStep === 2 ? { lat: activeRide.dropoff_lat, lng: activeRide.dropoff_lng } : null;
    // Ignore instructions from the previous leg until the map returns the current route.
    const displayedNavInfo = navigationPreview && (
        navInfo?.navigationRideId !== activeRide?.id || navInfo?.navigationStep !== navStep
        || navInfo?.routeSession !== `${activeRide?.id}:${navStep}:${navigationTarget?.lat}:${navigationTarget?.lng}`
    ) ? null : navInfo;
    const routeDataHandler = useCallback((data) => setNavInfo(data), [setNavInfo]);

    // Turn-by-turn voice navigation. Sólo activa cuando hay un viaje
    // activo (no decimos nada al chofer mientras espera solicitudes).
    // El hook anuncia cada maniobra a 300m, vuelve a anunciar a 50m,
    // y dice "Has llegado a tu destino" al final de la ruta.
    useVoiceNavigation({
        steps:           displayedNavInfo?.steps,
        currentLocation: currentLoc,
        enabled:         !!activeRide && !navigationPreview,
        speak,
    });

    const previewAnnouncements = useRef({ session: null, keys: new Set(), arrivalAnnounced: false });
    useEffect(() => {
        const session = navigationPreview ? `${activeRide.id}:${navStep}` : null;
        if (previewAnnouncements.current.session !== session) {
            previewAnnouncements.current = { session, keys: new Set(), arrivalAnnounced: false };
        }
        if (!navigationPreview || !voiceEnabled || showPaymentQR || (navStep === 1 && arrivalTime)) return;
        const arrival = navigationArrivalPrompt(displayedNavInfo, currentLoc, navigationTarget, navStep);
        if (arrival) {
            if (!previewAnnouncements.current.arrivalAnnounced) {
                previewAnnouncements.current.arrivalAnnounced = true;
                speak(arrival.text);
            }
            return;
        }
        const prompt = previewVoicePrompt(displayedNavInfo, currentLoc);
        const keys = previewAnnouncements.current.keys;
        if (!prompt || keys.has(prompt.key)) return;
        keys.add(prompt.key);
        if (keys.size > 100) keys.delete(keys.values().next().value);
        speak(prompt.text);
    }, [navigationPreview, activeRide?.id, navStep, voiceEnabled, showPaymentQR, arrivalTime, displayedNavInfo, currentLoc, navigationTarget?.lat, navigationTarget?.lng, speak]);

    // A temporary lookup failure is not evidence that this is a passenger.
    // Keep the existing server profile/unique-session check on direct access.
    useEffect(() => {
        let cancelled = false;
        const checkUser = async () => {
            try {
                const { user, profile: userProfile } = await readSessionProfile(supabase, { verified: true, fields: '*' });
                if (cancelled) return;
                if (!user) {
                    navigate('/auth', { replace: true });
                    return;
                }
                if (userProfile.role !== 'driver') {
                    toast.error("Acceso denegado: Solo conductores.");
                    navigate('/', { replace: true });
                    return;
                }

                const localSessionId = localStorage.getItem('session_id');
                if (userProfile.current_session_id && localSessionId !== userProfile.current_session_id) {
                    toast.warning("⚠️ Se ha iniciado sesión en otro dispositivo. Cerrando sesión...");
                    await supabase.auth.signOut();
                    if (!cancelled) navigate('/auth', { replace: true });
                    return;
                }

                setProfile(userProfile);
                setIsOnline(userProfile.status === 'online');
                setLoading(false);
            } catch {
                if (!cancelled) {
                    setProfileLoadError(true);
                    setLoading(false);
                }
            }
        };
        void checkUser();
        return () => { cancelled = true; };
    }, [navigate, profileLoadAttempt]);

    // Notification Action listener on startup (Native platform only)
    useEffect(() => {
        const setupNotifications = async () => {
            if (Capacitor.isNativePlatform()) {
                const perm = await LocalNotifications.requestPermissions();
                if (perm.display !== 'granted') console.warn('Permissions denied');

                await LocalNotifications.createChannel({
                    id: 'higo_rides_v13_immediate',
                    name: 'New Ride Requests (High Priority)',
                    importance: 5,
                    visibility: 1,
                    sound: 'alert_sound.wav',
                    vibration: true
                });

                await LocalNotifications.registerActionTypes({
                    types: [
                        {
                            id: 'RIDE_REQUEST_ACTIONS',
                            actions: [
                                {
                                    id: 'ACCEPT',
                                    title: '✅ Aceptar Viaje',
                                    foreground: true
                                }
                            ]
                        }
                    ]
                });
            }
        };

        setupNotifications();

        let listenerHandle;
        const registerListener = async () => {
            if (Capacitor.isNativePlatform()) {
                listenerHandle = await LocalNotifications.addListener('localNotificationActionPerformed', async (notification) => {
                    if (notification.actionId === 'ACCEPT' || notification.actionId === 'tap') {
                        const rideId = notification.notification.extra?.rideId;
                        if (rideId) {
                            try {
                                const { data: { user } } = await supabase.auth.getUser();
                                if (user) {
                                    await acceptRideRequest(rideId);
                                    window.location.reload();
                                }
                            } catch (e) { console.error("Accept fail:", e); }
                        }
                    }
                });
            }
        };

        registerListener();

        return () => {
            if (listenerHandle) listenerHandle.remove();
        };
    }, []);

    // Deep link callback Accept button on native app
    useEffect(() => {
        const handleDeepLink = async (event) => {
            if (event.url.includes('higo://accept')) {
                const url = new URL(event.url);
                const rideId = url.searchParams.get('rideId') || event.url.split('rideId=')[1];

                if (rideId) {
                    try {
                        const { data: { user } } = await supabase.auth.getUser();
                        if (user) {
                            await acceptRideRequest(rideId);

                            toast.success("¡Viaje aceptado desde notificación!");
                            window.location.reload();
                        }
                    } catch (e) {
                        console.error("Deep link accept error:", e);
                    }
                }
            }
        };

        // Remover SOLO este listener en el cleanup: removeAllListeners
        // pisaría también el handler global de App Links de App.jsx.
        let deepLinkSub;
        App.addListener('appUrlOpen', handleDeepLink).then(sub => { deepLinkSub = sub; });

        App.getLaunchUrl().then(launchUrl => {
            if (launchUrl && launchUrl.url) {
                handleDeepLink(launchUrl);
            }
        });

        return () => {
            deepLinkSub?.remove?.();
        };
    }, []);

    // Realtime Session Multi-Device Checker
    useEffect(() => {
        if (!profile?.id) return;

        const channel = supabase
            .channel(`profile:${profile.id}`)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${profile.id}` }, (payload) => {
                const newSessionId = payload.new.current_session_id;
                const localSessionId = localStorage.getItem('session_id');

                if (newSessionId && newSessionId !== localSessionId) {
                    toast.warning("⚠️ Tu sesión ha sido cerrada porque se ingresó desde otro equipo.");
                    supabase.auth.signOut().then(() => navigate('/auth'));
                }
            })
            .subscribe();

        return () => supabase.removeChannel(channel);
    }, [profile?.id]);

    // Realtime listener for incoming trip requests. Production dispatch is
    // directed: a driver must only hydrate active rows from ride_offers. The
    // legacy rides channel remains as a guarded rollback path.
    useEffect(() => {
        let channel;
        let reconcileTimer;
        let disposed = false;
        let reconcileRequests = null;

        if (!isOnline || !profile?.id) {
            setRequests([]);
            setSubscriptionStatus('DISCONNECTED');
            return undefined;
        }

        const resyncWhenVisible = () => {
            if (document.visibilityState === 'visible') void reconcileRequests?.();
        };

        const setupRealtime = async () => {
            setSubscriptionStatus('CONNECTING');

            let directedOffersEnabled = FEATURES.directedRideOffers;
            try {
                directedOffersEnabled = await Promise.race([
                    areDirectedRideOffersEnabled(),
                    new Promise((_, reject) => {
                        window.setTimeout(() => reject(new Error('directed offers flag timeout')), 5000);
                    }),
                ]);
            } catch (error) {
                console.warn('[driver-offers] runtime flag unavailable; using build flag:', error);
            }
            if (disposed) return;

            if (directedOffersEnabled) {
                const reconcileDirectedOffers = async () => {
                    try {
                        const offers = await listDirectedRideOffers(20);
                        if (!disposed) {
                            processRequests(offers, true, true);
                            setSubscriptionStatus((current) => (
                                current === 'SUBSCRIBED' ? current : 'POLLING'
                            ));
                        }
                    } catch (error) {
                        if (!disposed) {
                            console.warn('[driver-offers] reconciliation failed:', error);
                            setRequests([]);
                        }
                    }
                };
                reconcileRequests = reconcileDirectedOffers;

                await reconcileDirectedOffers();
                if (disposed) return;

                channel = supabase
                    .channel(`driver-ride-offers:${profile.id}`)
                    .on('postgres_changes', {
                        event: '*',
                        schema: 'public',
                        table: 'ride_offers',
                        filter: `driver_id=eq.${profile.id}`,
                    }, () => void reconcileDirectedOffers())
                    .subscribe((status) => {
                        if (status === 'SUBSCRIBED') {
                            setSubscriptionStatus('SUBSCRIBED');
                            void reconcileDirectedOffers();
                            return;
                        }
                        if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
                            setSubscriptionStatus('POLLING');
                            return;
                        }
                        if (status === 'CONNECTING') {
                            setSubscriptionStatus((current) => (
                                current === 'POLLING' ? current : 'CONNECTING'
                            ));
                            return;
                        }
                        setSubscriptionStatus(status);
                    });

                // Expirations do not emit UPDATE events, so reconcile against the
                // server periodically and whenever the app returns to foreground.
                reconcileTimer = window.setInterval(reconcileDirectedOffers, 5000);
                return;
            }

            const fetchLegacyRequests = async () => {
                const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
                const { data, error } = await supabase
                    .from('rides')
                    .select('*')
                    .eq('status', 'requested')
                    .is('driver_id', null)
                    .gte('created_at', tenMinAgo)
                    .order('created_at', { ascending: false })
                    .limit(20);

                if (error) {
                    console.warn('[driver-rides] legacy reconciliation failed:', error);
                    if (!disposed) setRequests([]);
                    return;
                }
                if (!disposed) {
                    processRequests(data || [], true);
                    setSubscriptionStatus((current) => (
                        current === 'SUBSCRIBED' ? current : 'POLLING'
                    ));
                }
            };
            reconcileRequests = fetchLegacyRequests;

            channel = supabase
                .channel('public:rides')
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'rides' }, (payload) => {
                    if (isDriverRideRequestAvailable(payload.new)) {
                        processRequests([payload.new], false);
                    }
                })
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rides' }, (payload) => {
                    if (!isDriverRideRequestAvailable(payload.new)) {
                        setRequests((current) => current.filter((ride) => ride.id !== payload.new.id));
                    } else {
                        processRequests([payload.new], false);
                    }
                })
                .subscribe((status) => {
                    if (status === 'SUBSCRIBED') {
                        setSubscriptionStatus('SUBSCRIBED');
                        void fetchLegacyRequests();
                        return;
                    }
                    if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
                        setSubscriptionStatus('POLLING');
                        return;
                    }
                    if (status === 'CONNECTING') {
                        setSubscriptionStatus((current) => (
                            current === 'POLLING' ? current : 'CONNECTING'
                        ));
                        return;
                    }
                    setSubscriptionStatus(status);
                });
        };

        window.addEventListener('focus', resyncWhenVisible);
        document.addEventListener('visibilitychange', resyncWhenVisible);
        void setupRealtime();

        return () => {
            disposed = true;
            window.removeEventListener('focus', resyncWhenVisible);
            document.removeEventListener('visibilitychange', resyncWhenVisible);
            if (reconcileTimer) window.clearInterval(reconcileTimer);
            if (channel) supabase.removeChannel(channel);
        };
    }, [isOnline, profile?.id, processRequests]);

    // Remove an offer as soon as its real server deadline passes. This is a
    // local UX guard; the five-second server reconciliation remains authoritative.
    useEffect(() => {
        if (!isOnline) return undefined;
        const id = window.setInterval(() => {
            setRequests((current) => current.filter((ride) => isDriverRideRequestAvailable(ride)));
        }, 1000);
        return () => window.clearInterval(id);
    }, [isOnline]);

    // Monitor sound loops when requests list transitions to empty
    useEffect(() => {
        if (requests.length === 0) {
            stopLoopingRequestAlert();
        }
    }, [requests]);

    // Toggle Driver Status Online / Offline. The RPC owns the state
    // transition so native and web clients use the same RLS-safe path.
    const toggleOnline = async () => {
        const nextOnline = !isOnline;
        if (nextOnline && profile.subscription_status === 'suspended') {
            if (window.confirm("⚠️ Tu membresía está vencida. Renuévala desde Higo Pay para volver a operar.\n\n¿Ir a renovar ahora?")) {
                navigate('/higo-pay');
            }
            return;
        }

        try {
            const { data, error } = await supabase.rpc('driver_set_online_status', {
                p_online: nextOnline,
            });
            if (error) throw error;

            const serverOnline = data?.online === true;
            setIsOnline(serverOnline);
            setProfile((current) => current ? {
                ...current,
                status: serverOnline ? 'online' : 'offline',
            } : current);
            if (!serverOnline) {
                setRequests([]);
                announcedRequestKeysRef.current.clear();
            }
            void speakOperationalMessage(serverOnline
                ? 'Ahora estás disponible para recibir servicios'
                : 'Ahora estás fuera de línea');
        } catch (error) {
            console.error('[driver-presence] status update failed:', error);
            toast.error(nextOnline
                ? `No se pudo conectar: ${error.message}`
                : `No se pudo desconectar: ${error.message}`);
        }
    };

    const handleLogout = async () => {
        if (activeRide) {
            toast.warning("Completa el viaje actual antes de salir.");
            return;
        }
        await supabase.auth.signOut();
        navigate('/');
    };

    if (profileLoadError) {
        return (
            <div className="min-h-screen bg-[#020617] text-white flex flex-col items-center justify-center gap-4 px-6 text-center">
                <p className="text-lg font-bold">No pudimos cargar tu perfil de conductor</p>
                <p className="text-sm text-slate-400">Comprueba tu conexión y vuelve a intentar.</p>
                <button type="button" onClick={() => { setProfileLoadError(false); setLoading(true); setProfileLoadAttempt(value => value + 1); }} className="px-6 py-3 rounded-xl bg-blue-600 font-bold">Reintentar</button>
            </div>
        );
    }
    if (loading) {
        return (
            <div className="h-screen w-full flex flex-col items-center justify-center bg-[#020617] text-white gap-3 font-sans">
                <span className="material-symbols-outlined text-4xl animate-spin text-blue-500">progress_activity</span>
                <span className="font-bold text-sm tracking-wider uppercase text-slate-400">Cargando Perfil...</span>
            </div>
        );
    }

    return (
        <div data-driver-navigation-layout data-driver-native={Capacitor.isNativePlatform()} className="h-screen w-full relative bg-[#020617] text-white overflow-hidden font-sans">
            {/* Background Interactive Map */}
            <div className="absolute inset-0 z-0">
                <InteractiveMap
                    origin={
                        navigationPreview ? currentLoc : (isOnline || activeRide) && (lastLocationRef.current || currentLoc || profile?.curr_lat)
                            ? {
                                lat: lastLocationRef.current?.latitude || currentLoc?.lat || Number(profile?.curr_lat),
                                lng: lastLocationRef.current?.longitude || currentLoc?.lng || Number(profile?.curr_lng)
                            }
                            : null
                    }
                    destination={navigationTarget}
                    assignedDriver={
                        (currentLoc || lastLocationRef.current) && profile ? {
                            lat: lastLocationRef.current?.latitude || currentLoc?.lat,
                            lng: lastLocationRef.current?.longitude || currentLoc?.lng,
                            heading: heading || profile?.heading || 0,
                            type: profile.vehicle_type || 'standard',
                            name: "Tu Vehículo",
                            plate: profile.license_plate
                        } : null
                    }
                    destinationIconType={navStep === 1 ? 'passenger' : 'flag'}
                    onRouteData={routeDataHandler}
                    routeColor={navigationPreview && navStep === 1 ? "#2563EB" : navStep === 1 ? "#22C55E" : "#8A2BE2"}
                    navigationPreview={navigationPreview}
                    navigationStyle={navigationStyle}
                    isDriver={true}
                    vehicleType={profile?.vehicle_type || 'standard'}
                    enableSimulation={false}
                    heading={heading}
                    activeRideId={activeRide?.id}
                    navStep={navStep}
                />
                <div className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/60 to-transparent pointer-events-none"></div>
            </div>

            {/* Content Overlays */}
            <div className="relative z-10 h-full flex flex-col pointer-events-none justify-between">
                
                {/* Header Controls (Only pointer events are auto) */}
                <div data-driver-header className="driver-control-header flex flex-wrap justify-between items-start gap-2 shrink-0 pointer-events-none">
                    {!activeRide && (
                        <div className="order-1 bg-[#0F172A]/90 backdrop-blur-md px-3 py-2 min-h-11 rounded-full border border-white/10 flex items-center gap-2 shadow-lg transition-all duration-300 pointer-events-auto">
                            <div className={`w-2.5 h-2.5 rounded-full ${isOnline && (subscriptionStatus === 'SUBSCRIBED' || subscriptionStatus === 'POLLING') ? 'bg-emerald-500 animate-pulse' : isOnline ? 'bg-amber-500 animate-pulse' : 'bg-red-500'}`}></div>
                            <span className="font-bold text-xs tracking-wider uppercase">
                                {!isOnline ? 'Desconectado' :
                                    (subscriptionStatus === 'SUBSCRIBED' || subscriptionStatus === 'POLLING') ? 'En línea' :
                                        subscriptionStatus === 'CONNECTING' ? 'Conectando...' :
                                            'Reconectando...'}
                            </span>
                        </div>
                    )}

                    {profile?.subscription_status === 'suspended' && (
                        <button
                            onClick={() => navigate('/higo-pay')}
                            className="order-3 basis-full max-w-max bg-red-500/20 hover:bg-red-500/30 backdrop-blur-md px-3 py-2 rounded-full border border-red-500/40 flex items-center gap-2 shadow-lg active:scale-95 transition-all pointer-events-auto"
                        >
                            <span className="material-symbols-outlined text-red-400 text-base">error</span>
                            <span className="font-bold text-xs text-red-300 tracking-wide">Renovar membresía</span>
                        </button>
                    )}

                    {profile?.subscription_status === 'active' && membershipDaysLeft !== null && membershipDaysLeft > 0 && membershipDaysLeft <= 7 && (
                        <button
                            onClick={() => navigate('/higo-pay')}
                            className={`order-3 basis-full max-w-max backdrop-blur-md px-3 py-2 rounded-full border flex items-center gap-2 shadow-lg active:scale-95 transition-all pointer-events-auto ${
                                membershipSeverity === 'critical'
                                    ? 'bg-red-500/20 hover:bg-red-500/30 border-red-500/40'
                                    : 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-500/40'
                            }`}
                        >
                            <span className={`material-symbols-outlined text-base ${
                                membershipSeverity === 'critical' ? 'text-red-400' : 'text-amber-400'
                            }`}>schedule</span>
                            <span className={`font-bold text-xs tracking-wide ${
                                membershipSeverity === 'critical' ? 'text-red-300' : 'text-amber-300'
                            }`}>
                                Vence en {membershipDaysLeft} {membershipDaysLeft === 1 ? 'día' : 'días'}
                            </span>
                        </button>
                    )}

                    <div data-driver-toolbar className="order-2 flex gap-1.5 ml-auto shrink-0 items-center pointer-events-auto">
                        <div ref={setQrControlContainer} className="w-11 h-11 shrink-0" />
                        <button onClick={() => navigate('/higo-pay')} aria-label="Higo Pay" className="w-11 h-11 shrink-0 bg-[#0F172A]/90 backdrop-blur-md rounded-full flex items-center justify-center border border-white/10 shadow-lg hover:bg-cyan-500/20 transition-colors" title="Higo Pay">
                            <span className="material-symbols-outlined text-cyan-400 text-lg">wallet</span>
                        </button>
                        <button onClick={() => navigate('/driver/stats')} aria-label="Mis estadísticas" className="w-11 h-11 shrink-0 bg-[#0F172A]/90 backdrop-blur-md rounded-full flex items-center justify-center border border-white/10 shadow-lg hover:bg-emerald-500/20 transition-colors" title="Mis estadísticas">
                            <span className="material-symbols-outlined text-white text-lg">bar_chart</span>
                        </button>
                        <button onClick={handleLogout} aria-label="Cerrar sesión" className="w-11 h-11 shrink-0 bg-[#0F172A]/90 backdrop-blur-md rounded-full flex items-center justify-center border border-white/10 shadow-lg hover:bg-red-500/20 transition-colors" title="Salir">
                            <span className="material-symbols-outlined text-white text-lg">logout</span>
                        </button>
                    </div>
                </div>

                {/* TRIP NAVIGATION HUD AND ACTION CARD */}
                {activeRide && !showPaymentQR && (
                    <TripInfoPanel
                        activeRide={activeRide}
                        navStep={navStep}
                        arrivalTime={arrivalTime}
                        waitElapsedSec={waitElapsedSec}
                        waitFee={waitFee}
                        completing={completing}
                        navInfo={displayedNavInfo}
                        navigationPreview={navigationPreview}
                        currentLocation={currentLoc}
                        navigationTarget={navigationTarget}
                        profile={profile}
                        voiceEnabled={voiceEnabled}
                        setVoiceEnabled={setVoiceEnabled}
                        handleMarkArrival={handleMarkArrival}
                        handleCompleteStep={handleCompleteStep}
                        navigate={navigate}
                    />
                )}

                {/* INCOMING PENDING REQUEST DRAWER */}
                {!activeRide && requests.length > 0 && (
                    <div className="p-4 w-full max-w-md mx-auto pointer-events-auto mt-auto">
                        <IncomingRequestCard
                            request={requests[0]}
                            onAccept={handleAcceptRide}
                            onDecline={(id) => {
                                setRequests(prev => prev.filter(r => r.id !== id));
                            }}
                        />
                    </div>
                )}

                {/* ONLINE/OFFLINE ACTION BUTTON (Idle state) */}
                {!activeRide && requests.length === 0 && (
                    <div className="p-6 w-full max-w-sm mx-auto pointer-events-auto mt-auto">
                        <button
                            onClick={toggleOnline}
                            className={`w-full py-4 rounded-2xl font-bold text-base shadow-2xl transition-all duration-300 flex items-center justify-center gap-2 active:scale-95 border ${isOnline
                                ? 'bg-red-500 hover:bg-red-600 text-white shadow-red-500/10 border-red-400/20'
                                : 'bg-[#0F172A]/95 hover:bg-slate-800 text-white border-white/10 shadow-lg'
                                }`}
                        >
                            <span className="material-symbols-outlined text-lg">{isOnline ? 'power_settings_new' : 'bolt'}</span>
                            {isOnline ? 'Desconectarse' : 'Conectarse (Ir Online)'}
                        </button>
                    </div>
                )}
            </div>

            {/* BILLING / PAYMENT POPUP MODAL */}
            <PaymentReceiptModal
                show={showPaymentQR}
                activeRide={activeRide}
                profile={profile}
                navStep={navStep}
                confirmDriverPayment={confirmDriverPayment}
                handleQRClosed={handleQRClosed}
                controlContainer={qrControlContainer}
            />

            {/* POD obligatorio antes de transición de envío */}
            {podRequired && activeRide && (
                <DeliveryPodCapture
                    rideId={activeRide.id}
                    kind={podRequired}
                    hideCancel={true}
                    onUploaded={(path) => {
                        const column = podRequired === 'pickup' ? 'pickup_pod_url' : 'delivery_pod_url';
                        setActiveRide({ ...activeRide, [column]: path });
                        setPodRequired(null);
                        setTimeout(() => handleCompleteStep(), 0);
                    }}
                />
            )}

            {/* COD: confirmar cobro en efectivo antes de cerrar el envío */}
            {showCodConfirm && activeRide && (
                <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-4 text-left pointer-events-auto">
                    <div className="bg-[#0a101f] rounded-3xl border border-amber-500/30 p-6 w-full max-w-sm">
                        <div className="flex items-center gap-3 mb-3">
                            <div className="w-12 h-12 rounded-full bg-amber-500/20 flex items-center justify-center">
                                <span className="material-symbols-outlined text-amber-400 text-2xl">payments</span>
                            </div>
                            <div>
                                <h2 className="text-lg font-bold text-white">Cobro Contra Entrega</h2>
                                <p className="text-xs text-gray-400">Antes de marcar entregado</p>
                            </div>
                        </div>
                        <p className="text-sm text-gray-200 mb-1">El remitente declaró un cobro de:</p>
                        <p className="text-3xl font-extrabold text-amber-400 mb-3 font-sans">USD {Number(activeRide.cod_amount).toFixed(2)}</p>
                        <p className="text-xs text-gray-400 mb-5 leading-relaxed">
                            Cobrá este monto <strong>en efectivo</strong> al destinatario al entregar.
                            Higo no maneja este dinero — queda con vos. Solo se audita en la app.
                        </p>
                        <div className="flex gap-3">
                            <button
                                onClick={() => setShowCodConfirm(false)}
                                className="flex-1 py-3 rounded-full border border-gray-700 text-gray-300 font-bold text-sm"
                            >
                                Aún no
                            </button>
                            <button
                                onClick={async () => {
                                    const { error } = await supabase
                                        .from('rides')
                                        .update({ cod_collected: true })
                                        .eq('id', activeRide.id);
                                    if (error) {
                                        toast.error(`No se pudo marcar cobrado: ${error.message}`);
                                        return;
                                    }
                                    setActiveRide({ ...activeRide, cod_collected: true, cod_collected_at: new Date().toISOString() });
                                    setShowCodConfirm(false);
                                    setTimeout(() => handleCompleteStep(), 0);
                                }}
                                className="flex-1 py-3 rounded-full bg-amber-500 hover:bg-amber-600 text-black font-bold text-sm"
                            >
                                Cobré
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

const SafeDriverDashboard = () => (
    <ErrorBoundary source="DriverDashboard">
        <DriverDashboard />
    </ErrorBoundary>
);

export default SafeDriverDashboard;
