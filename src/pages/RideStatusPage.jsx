import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '../services/supabase';
import { LocalNotifications } from '@capacitor/local-notifications';
import InteractiveMap from '../components/InteractiveMap';
import { triggerEmergencyAlert } from '../utils/triggerEmergencyAlert';
import { toast } from '../components/Toast';
import { useFabLift } from '../hooks/useFabLift';
import { announcePassengerRideState } from '../utils/passengerRideVoice';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';

import { getOfficialBcvRate } from '../services/bcv';
import { rideBcv } from '../utils/rideBcv.mjs';

function RidePaymentAmount({ price }) {
    const [quote, setQuote] = useState(undefined);
    useEffect(() => {
        let active = true;
        const load = () => getOfficialBcvRate().catch(() => null).then(result => {
            if (!active) return;
            setQuote(result ?? null);
            if (rideBcv(price, result)) clearInterval(retry);
        });
        const retry = setInterval(load, 35000);
        load();
        return () => { active = false; clearInterval(retry); };
    }, [price]);

    const bs = rideBcv(price, quote);
    return (
        <div className="text-center mb-4" aria-live="polite">
            <p className="font-bold">Monto a pagar: ${Number(price || 0).toFixed(2)} USD</p>
            {bs ? (
                <>
                    <p className="text-xl font-bold text-emerald-300">Bs. {bs.total}</p>
                    <p className="text-xs text-gray-300">Tasa BCV · 1 USD = Bs. {bs.rate}</p>
                </>
            ) : (
                <p className="text-xs text-gray-300">
                    {quote === undefined ? 'Consultando tasa BCV…' : 'Tasa BCV no disponible. Reintentando…'}
                </p>
            )}
        </div>
    );
}

const RideStatusPage = () => {
    const { id } = useParams();
    const navigate = useNavigate();
    const bottomSheetRef = useRef(null);
    const [ride, setRide] = useState(null);
    const [driver, setDriver] = useState(null);
    // Sube la burbuja de soporte por encima de la tarjeta inferior del viaje.
    // Método por rect.top (igual que el driver, que quedó perfecto) con gap mayor
    // porque la tarjeta del pasajero es más baja. IMPORTANTE: se activa con
    // !!ride — RideStatusPage hace `if (!ride) return <Loading>` antes de
    // renderizar el sheet, así que sin este gate el efecto corría con ref=null
    // (sheet aún no montado) y nunca medía la tarjeta (bug: la burbuja no subía).
    useFabLift(bottomSheetRef, !!ride, { gap: 72 });
    const [rating, setRating] = useState(0);
    const [feedback, setFeedback] = useState("");
    const [submitted, setSubmitted] = useState(false);

    const [showDriverDetails, setShowDriverDetails] = useState(true);
    const [showCancelModal, setShowCancelModal] = useState(false);
    const [selectedReason, setSelectedReason] = useState(null);
    const [trackingToken, setTrackingToken] = useState(null);
    const [generatingToken, setGeneratingToken] = useState(false);

    const [showDeliverySuccessModal, setShowDeliverySuccessModal] = useState(false);
    const [pickupPodSignedUrl, setPickupPodSignedUrl] = useState(null);
    const [deliveryPodSignedUrl, setDeliveryPodSignedUrl] = useState(null);
    const statusRef = useRef(null);
    // Rastrea si el conductor ya marcó llegada al origen (arrived_at_pickup_at).
    // El status NO cambia al marcar llegada (sigue 'accepted'), así que sin esto
    // el pasajero nunca se enteraba de que el conductor llegó al punto de encuentro.
    const arrivedPickupRef = useRef(false);

    const isDelivery = ride?.service_type === 'delivery' || !!ride?.delivery_info;

    const shareTracking = async () => {
        if (generatingToken) return;
        setGeneratingToken(true);
        try {
            let token = trackingToken;
            if (!token) {
                // Buscar uno vigente
                const { data: existing } = await supabase
                    .from('delivery_tracking_tokens')
                    .select('token,expires_at')
                    .eq('ride_id', ride.id)
                    .gt('expires_at', new Date().toISOString())
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                if (existing?.token) {
                    token = existing.token;
                } else {
                    const { data: created, error } = await supabase
                        .from('delivery_tracking_tokens')
                        .insert({ ride_id: ride.id })
                        .select('token')
                        .single();
                    if (error) throw error;
                    token = created.token;
                }
                setTrackingToken(token);
            }

            const url = `${window.location.origin}/#/track/${token}`;
            const receiverName = ride?.delivery_info?.receiverName || 'destinatario';
            const text = `Hola ${receiverName}, te envío un paquete con Higo Envíos. Podés ver el estado en tiempo real acá: ${url}`;

            // Si hay Web Share API, usarla. Si no, abrir WhatsApp con el destinatario.
            if (navigator.share) {
                await navigator.share({ title: 'Higo Envíos · Tracking', text, url });
            } else {
                const receiverPhone = (ride?.delivery_info?.receiverPhone || '').replace(/[^0-9]/g, '');
                const waUrl = receiverPhone
                    ? `https://wa.me/${receiverPhone}?text=${encodeURIComponent(text)}`
                    : `https://wa.me/?text=${encodeURIComponent(text)}`;
                window.open(waUrl, '_blank');
            }
        } catch (err) {
            console.error(err);
            toast.error(`No se pudo generar el link: ${err.message || err}`);
        } finally {
            setGeneratingToken(false);
        }
    };

    const cancelReasons = [
        { icon: 'schedule', text: "La espera fue demasiado larga" },
        { icon: 'directions_walk', text: "Hubo un cambio de planes" },
        { icon: 'payments', text: "El conductor pidió dinero extra" },
        { icon: 'person_cancel', text: "El conductor me pidió que cancele el viaje" },
        { icon: 'directions_car', text: "El automóvil no venía hacia mí" },
        { icon: 'star', text: "Baja calificación del conductor" },
        { icon: 'history', text: "El conductor se fue sin mí" }
    ];

    const handleCancelRide = async () => {
        if (!selectedReason) {
            toast.error("Por favor selecciona un motivo");
            return;
        }

        const { error } = await supabase
            .from('rides')
            .update({
                status: 'cancelled',
                cancellation_reason: selectedReason
            })
            .eq('id', id);

        if (error) {
            console.error(error);
            toast.error(`Error al cancelar el viaje: ${error.message}`);
        } else {
            toast.info("El viaje ha sido cancelado y el conductor ha sido notificado.");
            navigate('/');
        }
    };

    useEffect(() => {
        // Request Notification Permissions on mount
        const requestPermissions = async () => {
            try {
                await LocalNotifications.requestPermissions();
            } catch (e) {
                console.error("Permission Error:", e);
            }
        };
        requestPermissions();

        fetchRide('initial');

        const channel = supabase
            .channel(`ride:${id}`)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rides', filter: `id=eq.${id}` }, async (payload) => {
                setRide(payload.new);

                const prevStatus = statusRef.current;
                const newStatus = payload.new.status;
                statusRef.current = newStatus;

                const isDel = payload.new.service_type === 'delivery' || !!payload.new.delivery_info;
                void announcePassengerRideState(payload.new);

                // Llegada al origen: el conductor marca arrived_at_pickup_at pero
                // el status NO cambia (sigue 'accepted'), así que se detecta aparte
                // del cambio de status (null -> con valor).
                if (payload.new.arrived_at_pickup_at && !arrivedPickupRef.current) {
                    arrivedPickupRef.current = true;
                    if (navigator.vibrate) navigator.vibrate([500, 300, 500]);
                    const arrivalBody = isDel
                        ? "📍 ¡El conductor llegó al punto de recolección!"
                        : "🚗 ¡Tu Higo Driver llegó al punto de encuentro!";
                    try {
                        await LocalNotifications.schedule({
                            notifications: [{
                                title: isDel ? "Higo Envíos" : "Higo",
                                body: arrivalBody,
                                id: new Date().getTime(),
                                schedule: { at: new Date(Date.now()) },
                                sound: 'beep.wav',
                            }]
                        });
                    } catch (e) {
                        console.error("Notification Error:", e);
                    }
                    // Sin toast: el aviso visual lo da el banner de llegada
                    // (evita el choque de dos mensajes a la vez).
                }

                if (prevStatus !== newStatus) {
                    // Transition detected!
                    if (isDel) {
                        if (newStatus === 'in_progress') {
                            if (navigator.vibrate) navigator.vibrate([500, 300, 500]);
                            try {
                                await LocalNotifications.schedule({
                                    notifications: [{
                                        title: "Higo Envíos",
                                        body: "📦 ¡Tu paquete ha sido recolectado! El conductor está en camino al destino.",
                                        id: new Date().getTime(),
                                        schedule: { at: new Date(Date.now()) },
                                        sound: 'beep.wav',
                                    }]
                                });
                            } catch (e) {
                                console.error("Notification Error:", e);
                            }
                            toast.success("📦 ¡Tu paquete ha sido recolectado! El conductor está en camino al destino.");
                        } else if (newStatus === 'arrived_at_dropoff') {
                            if (navigator.vibrate) navigator.vibrate([500, 300, 500]);
                            try {
                                await LocalNotifications.schedule({
                                    notifications: [{
                                        title: "Higo Envíos",
                                        body: "📍 ¡El conductor ha llegado al destino de entrega!",
                                        id: new Date().getTime(),
                                        schedule: { at: new Date(Date.now()) },
                                        sound: 'beep.wav',
                                    }]
                                });
                            } catch (e) {
                                console.error("Notification Error:", e);
                            }
                            toast.info("📍 ¡El conductor ha llegado al destino de entrega!");
                        } else if (newStatus === 'completed') {
                            if (navigator.vibrate) navigator.vibrate([800, 200, 800]);
                            try {
                                await LocalNotifications.schedule({
                                    notifications: [{
                                        title: "Higo Envíos",
                                        body: "🎉 ¡Tu envío ha sido entregado con éxito!",
                                        id: new Date().getTime(),
                                        schedule: { at: new Date(Date.now()) },
                                        sound: 'beep.wav',
                                    }]
                                });
                            } catch (e) {
                                console.error("Notification Error:", e);
                            }
                            toast.success("🎉 ¡Tu envío ha sido entregado con éxito!");
                            setShowDeliverySuccessModal(true);
                        }
                    } else {
                        // Standard Ride Transitions
                        if (newStatus === 'in_progress') {
                            if (navigator.vibrate) navigator.vibrate([500, 300, 500]);
                            try {
                                await LocalNotifications.schedule({
                                    notifications: [{
                                        title: "Higo",
                                        body: "🚗 ¡Tu viaje ha comenzado! Vas rumbo a tu destino.",
                                        id: new Date().getTime(),
                                        schedule: { at: new Date(Date.now()) },
                                        sound: 'beep.wav',
                                    }]
                                });
                            } catch (e) {
                                console.error("Notification Error:", e);
                            }
                            // Sin toast: el aviso visual lo da el banner de viaje
                            // iniciado (mismo estilo que el de llegada).
                        }
                    }
                }

                if (payload.new.driver_id) {
                    const { data } = await supabase.from('profiles').select('*').eq('id', payload.new.driver_id).single();
                    if (data) setDriver(data);
                }
            })
            .subscribe();

        // NOTA: el polling cada 2s a fetchRide() que vivía acá como
        // "backup in case socket fails" se eliminó. El channel `ride:${id}`
        // con filter server-side (id=eq.{id}) ya cubre el caso, y Supabase
        // realtime reconecta automáticamente con backoff si el socket cae.
        // Eran 30 queries/min/pasajero contra rides por nada — castigaba
        // batería en mobile y API quota.

        return () => {
            supabase.removeChannel(channel);
        };
    }, [id]);

    // Realtime Driver Location Tracking
    useEffect(() => {
        if (!ride?.driver_id) return;

        const channel = supabase
            .channel(`driver_loc:${ride.driver_id}`)
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'profiles',
                filter: `id=eq.${ride.driver_id}`
            }, (payload) => {
                // Merge new profile data (especially curr_lat/lng) into driver state
                setDriver(prev => ({ ...prev, ...payload.new }));
            })
            .subscribe();

        return () => supabase.removeChannel(channel);
    }, [ride?.driver_id]);

    // --- FRESHNESS TIMER LOGIC ---
    const [lastPacketTime, setLastPacketTime] = useState(Date.now());
    const [secondsAgo, setSecondsAgo] = useState(0);


    const [pollingStatus, setPollingStatus] = useState("Init"); // Debug Polling

    useEffect(() => {
        if (driver?.curr_lat) {
            setLastPacketTime(Date.now());
            setSecondsAgo(0);
        }
    }, [driver?.curr_lat, driver?.curr_lng]);

    // 2. Tick every second to update UI
    useEffect(() => {
        const interval = setInterval(() => {
            setSecondsAgo(Math.floor((Date.now() - lastPacketTime) / 1000));
        }, 1000);
        return () => clearInterval(interval);
    }, [lastPacketTime]);

    useEffect(() => {
        if (ride?.pickup_pod_url && !pickupPodSignedUrl) {
            supabase.storage
                .from('delivery-pods')
                .createSignedUrl(ride.pickup_pod_url, 3600)
                .then(({ data }) => {
                    if (data?.signedUrl) setPickupPodSignedUrl(data.signedUrl);
                })
                .catch(err => console.error("Error creating signed URL for pickup POD:", err));
        }
    }, [ride?.pickup_pod_url, pickupPodSignedUrl]);

    useEffect(() => {
        if (ride?.delivery_pod_url && !deliveryPodSignedUrl) {
            supabase.storage
                .from('delivery-pods')
                .createSignedUrl(ride.delivery_pod_url, 3600)
                .then(({ data }) => {
                    if (data?.signedUrl) setDeliveryPodSignedUrl(data.signedUrl);
                })
                .catch(err => console.error("Error creating signed URL for delivery POD:", err));
        }
    }, [ride?.delivery_pod_url, deliveryPodSignedUrl]);

    const fetchRide = async (source = 'manual') => {
        const { data, error } = await supabase.from('rides').select('*').eq('id', id).single();
        if (data) {
            const previousStatus = statusRef.current;
            const previousArrived = arrivedPickupRef.current;
            const nextArrived = Boolean(data.arrived_at_pickup_at);

            setRide(data);

            const isDel = data.service_type === 'delivery' || !!data.delivery_info;
            arrivedPickupRef.current = nextArrived;
            statusRef.current = data.status;
            void announcePassengerRideState(data);

            if (data.status === 'completed' && isDel) {
                setShowDeliverySuccessModal(true);
            }

            if (
                source !== 'initial'
                && (previousStatus !== data.status || previousArrived !== nextArrived)
            ) {
                console.debug('[ride-sync] passenger state refreshed', {
                    source,
                    rideId: data.id,
                    previousStatus,
                    nextStatus: data.status,
                    arrivedAtPickup: nextArrived,
                });
            }

            if (data.driver_id) {
                // Fetch driver specifically to bypass Realtime lag if needed
                const { data: driverData, error: driverError } = await supabase.from('profiles').select('*').eq('id', data.driver_id).single();

                if (driverData) {
                    setDriver(driverData);
                    setPollingStatus("OK");
                } else {
                    setPollingStatus(driverError ? `ERR: ${driverError.code}` : "NULL");
                }
            } else {
                setPollingStatus("NoDriver");
            }
        } else {
            setPollingStatus(error ? `RideERR: ${error.code || 'unknown'}` : "RideNull");
        }
    };

    // Android suspends the WebView and its realtime socket while the passenger
    // uses another app. On every resume/visibility change we reconnect and
    // fetch the authoritative row. A low-frequency visible-only poll is the
    // final safety net for OEMs that silently drop websocket subscriptions.
    useEffect(() => {
        let nativeListener = null;
        let disposed = false;
        let syncInFlight = false;
        let lastSyncAt = 0;

        const syncRideNow = async (reason) => {
            if (disposed || syncInFlight) return;
            const now = Date.now();
            if (reason !== 'visible-poll' && now - lastSyncAt < 750) return;

            syncInFlight = true;
            try {
                try { supabase.realtime.connect(); } catch { /* already connected */ }
                await fetchRide(reason);
                lastSyncAt = Date.now();
            } catch (syncError) {
                console.warn('[ride-sync] refresh failed:', reason, syncError);
            } finally {
                syncInFlight = false;
            }
        };

        const onVisible = () => {
            if (document.visibilityState === 'visible') {
                void syncRideNow('visibility');
            }
        };
        const onFocus = () => void syncRideNow('focus');
        const onPageShow = () => void syncRideNow('pageshow');
        const onOnline = () => void syncRideNow('online');

        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onFocus);
        window.addEventListener('pageshow', onPageShow);
        window.addEventListener('online', onOnline);

        const visiblePoll = window.setInterval(() => {
            const currentStatus = String(statusRef.current || '').toLowerCase();
            if (document.visibilityState !== 'visible') return;
            if (currentStatus === 'completed' || currentStatus === 'cancelled') return;
            void syncRideNow('visible-poll');
        }, 10000);

        if (Capacitor.isNativePlatform()) {
            void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
                if (isActive) void syncRideNow('native-resume');
            }).then((listener) => {
                nativeListener = listener;
                if (disposed) nativeListener?.remove?.();
            }).catch((listenerError) => {
                console.warn('[ride-sync] native resume listener unavailable:', listenerError);
            });
        }

        return () => {
            disposed = true;
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('pageshow', onPageShow);
            window.removeEventListener('online', onOnline);
            window.clearInterval(visiblePoll);
            nativeListener?.remove?.();
        };
    }, [id]); // fetchRide intentionally closes over the current ride id

    // NOTA: el polling cada 3s a profiles para refrescar driver location
    // se eliminó. El channel `driver_loc:${ride.driver_id}` con filter
    // server-side ya recibe el UPDATE cuando el chofer actualiza GPS
    // (update_driver_gps RPC). El polling era 20 queries/min/pasajero
    // duplicadas con el channel.
    // Si el realtime cae, el indicador "hace X segundos" del UI (ver
    // efecto del tick 1s más abajo) se hace evidente y el usuario puede
    // refrescar manualmente; mejor que drenar batería en silencio.

    // NOTA: el selector de propinas (D.P4) se retiró del UI por
    // decisión de producto — confundía a los pasajeros al final del
    // viaje. Las columnas tip_amount/tip_paid_at de mig 39 quedan en
    // DB por si se reactiva el feature después, pero el UPDATE de
    // submitRating ya no las toca; quedan en su default 0/NULL.

    const submitRating = async () => {
        const { error } = await supabase
            .from('rides')
            .update({ rating, feedback })
            .eq('id', id);

        if (!error) {
            setSubmitted(true);
            setTimeout(() => navigate('/'), 2000);
        } else {
            console.error('Rating/tip submit failed:', error);
        }
    };

    const confirmPayment = async (method) => {
        const updates = {
            payment_confirmed_by_user: true,
            payment_method: method
        };
        // Si el conductor ya confirmó, cerramos con timestamp.
        if (ride?.payment_confirmed_by_driver) {
            updates.payment_confirmed_at = new Date().toISOString();
        }
        const { error } = await supabase
            .from('rides')
            .update(updates)
            .eq('id', id);
        if (error) {
            toast.error(`No se pudo confirmar el pago: ${error.message}`);
        } else {
            setRide(prev => ({ ...prev, ...updates }));
        }
    };

    const handleShare = async () => {
        if (navigator.share) {
            try {
                await navigator.share({
                    title: 'Mi Viaje en Higo',
                    text: `Estoy viajando en Higo. Sigue mi ruta aquí:`,
                    url: window.location.href,
                });
            } catch (_err) {
                // share failed — fallback to clipboard handled below
            }
        } else {
            toast.success('Enlace copiado al portapapeles');
        }
    };

    const handleSecurity = () => {
        toast.warning("¡MODO EMERGENCIA ACTIVADO! Se ha notificado a tus contactos de confianza y al soporte Higo.");
    };

    const handleDestination = () => {
        toast.info(`Destino: ${ride?.dropoff || 'Desconocido'} · ETA: 10:45 PM`);
    };

    const handleOpenChat = () => {
        window.dispatchEvent(new CustomEvent('open-chat', { detail: { rideId: id } }));
    };

    const handleSOS = () => {
        const ok = confirm(
            "🚨 ALERTA DE EMERGENCIA\n\n" +
            "Vamos a:\n" +
            "  • Notificar al equipo Higo con tu ubicación actual\n" +
            "  • Compartir datos del viaje y del conductor con soporte\n" +
            "  • Llamar al 911 inmediatamente después\n\n" +
            "¿Continuar?"
        );
        if (!ok) return;
        // Fire-and-forget el alert al backend: NO esperamos respuesta
        // antes de llamar al 911. Si la red está mal, el tel: tiene
        // prioridad. El backend reintentará el email del lado del
        // servidor; el sos_event queda registrado de todas formas si
        // la request HTTP llegó a iniciarse.
        triggerEmergencyAlert({ rideId: ride?.id, triggeredBy: 'passenger' })
            .catch(err => console.error('Emergency alert failed:', err));
        window.location.href = 'tel:911';
    };

    if (!ride) return <div className="h-screen flex items-center justify-center bg-[#0F1014] text-white">Loading...</div>;

    return (
        <div className="h-screen bg-[#0F1014] relative overflow-hidden font-sans text-white">

            {/* Map Grid Background -> Real Map */}
            <div className="absolute inset-0 z-0">
                <InteractiveMap
                    className="w-full h-full"
                    center={
                        (driver?.curr_lat && !isNaN(Number(driver.curr_lat)))
                            ? { lat: Number(driver.curr_lat), lng: Number(driver.curr_lng) }
                            : (ride?.pickup_lat ? { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) } : null)
                    }
                    origin={
                        (ride?.status === 'searching')
                            ? { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) } // Center on Pickup for Radar
                            : ((driver?.curr_lat && !isNaN(Number(driver.curr_lat)))
                                ? { lat: Number(driver.curr_lat), lng: Number(driver.curr_lng) } // Driver Location
                                : { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) }) // Fallback
                    }
                    destination={
                        (ride?.status === 'searching')
                            ? null // No route during search
                            : (ride?.status === 'accepted')
                                ? { lat: Number(ride.pickup_lat), lng: Number(ride.pickup_lng) } // Route Driver -> Pickup
                                : (ride?.dropoff_lat ? { lat: Number(ride.dropoff_lat), lng: Number(ride.dropoff_lng) } : null) // Route Driver -> Dropoff (In Progress)
                    }
                    assignedDriver={driver && !isNaN(Number(driver.curr_lat)) ? {
                        lat: Number(driver.curr_lat),
                        lng: Number(driver.curr_lng),
                        type: driver.vehicle_type || 'standard',
                        heading: Number(driver.heading || 0),
                        name: driver.full_name,
                        plate: driver.license_plate
                    } : null}
                    routeColor="#3B82F6" // Blue for passenger tracking
                    enableSimulation={false}
                />
            </div>
            {/* Reduced opacity for map visibility */}
            <div className="absolute inset-0 bg-black/10 pointer-events-none"></div>

            {/* Top Bar */}
            <div className="absolute top-6 left-6 right-6 z-20 flex justify-between items-start">
                <button onClick={() => navigate(-1)} className="w-12 h-12 bg-[#1A1E29] border border-white/5 rounded-full flex items-center justify-center shadow-lg active:scale-95 transition-transform">
                    <span className="material-symbols-outlined text-white">arrow_back</span>
                </button>

                {/* Status Pill Removed as per user request to clear map */}


                {isDelivery && ride?.status !== 'cancelled' && ride?.status !== 'completed' ? (
                    <button
                        onClick={shareTracking}
                        disabled={generatingToken}
                        className="px-4 h-12 bg-emerald-500 hover:bg-emerald-600 rounded-full flex items-center gap-2 shadow-lg shadow-emerald-500/30 active:scale-95 transition-all disabled:opacity-50"
                        title="Compartir link de tracking con el destinatario"
                    >
                        <span className="material-symbols-outlined text-white text-base">share</span>
                        <span className="text-white text-xs font-bold">Compartir</span>
                    </button>
                ) : (
                    <div className="w-12"></div>
                )}
            </div>

            {/* Banner de llegada al origen: verde y prominente. Solo mientras el
                conductor ya marcó llegada (arrived_at_pickup_at) y el viaje aún
                no arranca (status 'accepted'). Al iniciar el viaje desaparece. */}
            {ride?.arrived_at_pickup_at && ride?.status === 'accepted' && (
                <div className="absolute top-24 left-4 right-4 z-20 flex justify-center animate-in fade-in slide-in-from-top-4 duration-300 pointer-events-none">
                    <div className="bg-blue-600 text-white rounded-2xl px-4 py-3 shadow-2xl shadow-blue-500/40 flex items-center gap-3 max-w-md w-full">
                        <span className="material-symbols-outlined text-3xl shrink-0">directions_car</span>
                        <div className="min-w-0">
                            <p className="font-extrabold leading-tight text-[15px]">
                                {isDelivery ? '¡El conductor llegó a recolectar!' : '¡Tu Higo Driver llegó!'}
                            </p>
                            <p className="text-xs text-white/90 leading-snug">
                                {isDelivery
                                    ? 'Te espera en el punto de recolección · 3 min de espera sin costo'
                                    : 'Te espera en el punto de encuentro · 3 min de espera sin costo'}
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Banner de viaje iniciado: mismo estilo nativo que el de llegada.
                Aparece cuando el viaje arranca (status 'in_progress'). */}
            {ride?.status === 'in_progress' && (
                <div className="absolute top-24 left-4 right-4 z-20 flex justify-center animate-in fade-in slide-in-from-top-4 duration-300 pointer-events-none">
                    <div className="bg-blue-600 text-white rounded-2xl px-4 py-3 shadow-2xl shadow-blue-500/40 flex items-center gap-3 max-w-md w-full">
                        <span className="material-symbols-outlined text-3xl shrink-0">{isDelivery ? 'local_shipping' : 'directions_car'}</span>
                        <div className="min-w-0">
                            <p className="font-extrabold leading-tight text-[15px]">
                                {isDelivery ? '¡Tu paquete va en camino!' : '¡Tu viaje ha comenzado!'}
                            </p>
                            <p className="text-xs text-white/90 leading-snug">
                                {isDelivery ? 'El conductor se dirige al destino de entrega' : 'Vas rumbo a tu destino'}
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Bottom Sheet - Driver Details */}
            <div ref={bottomSheetRef} className={`absolute bottom-0 left-0 right-0 bg-[#1A1F2E] rounded-t-[32px] p-6 pb-8 transition-transform duration-300 z-30 ${ride.status === 'completed' && !isDelivery ? 'max-h-[92dvh] overflow-y-auto' : ''} ${showDriverDetails ? 'translate-y-0' : 'translate-y-[85%]'}`}>

                {/* Drag Handle */}
                <div className="w-12 h-1.5 bg-gray-600/50 rounded-full mx-auto mb-6 cursor-pointer" onClick={() => setShowDriverDetails(!showDriverDetails)}></div>

                {/* Driver Info Header */}
                {driver ? (
                    <div className="flex items-center gap-4 mb-6">
                        <div className="relative">
                            <div className="w-16 h-16 rounded-full bg-gray-700 bg-center bg-cover border-2 border-white/10"
                                style={{ backgroundImage: `url('${driver.avatar_url || "https://picsum.photos/200"}')` }}>
                            </div>
                            <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-[#1A1E29] border border-white/10 px-2 py-0.5 rounded-full flex items-center gap-1 text-[10px]">
                                <span className="text-yellow-400 text-xs">★</span> 4.9
                            </div>
                        </div>
                        <div className="flex-1">
                            <h2 className="text-xl font-bold text-white">{driver.full_name}</h2>
                            <p className="text-gray-400 text-sm">{driver.vehicle_brand} {driver.vehicle_model} • {driver.vehicle_color}</p>
                        </div>
                        <div className="flex flex-col items-end">
                            <div className="px-3 py-1.5 rounded-xl border border-white/10 bg-[#252A3A] text-center">
                                <p className="text-[9px] text-gray-400 uppercase font-bold text-center">PLACA</p>
                                <p className="font-mono font-bold text-white tracking-widest leading-none mt-0.5">{driver.license_plate}</p>
                            </div>
                            {/* GPS ACTIVE INDICATOR REMOVED */}
                        </div>
                    </div>
                ) : (
                    <div className="mb-6 flex flex-col items-center justify-center py-4 relative">
                        {/* Radar Animation */}
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <div className="w-64 h-64 border border-blue-500/10 rounded-full animate-ping [animation-duration:3s]"></div>
                            <div className="absolute w-48 h-48 border border-blue-500/20 rounded-full animate-ping [animation-duration:2s]"></div>
                            <div className="absolute w-32 h-32 border border-blue-500/30 rounded-full animate-ping [animation-duration:1s]"></div>
                        </div>

                        <div className="w-16 h-16 bg-blue-500/10 rounded-full flex items-center justify-center mb-4 relative z-10 animate-pulse">
                            <span className="material-symbols-outlined text-blue-400 text-3xl">radar</span>
                        </div>

                        <h2 className="text-xl font-bold text-white text-center">Buscando un Higo Driver...</h2>
                        <p className="text-gray-400 text-sm mt-1 text-center max-w-[250px]">Estamos conectando con los Higo Drivers cercanos</p>
                    </div>
                )}

                {/* Actions */}
                {driver && (
                    <div className="flex gap-4">
                        {driver.phone && (
                            <button onClick={() => window.location.href = `tel:${driver.phone}`} className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-4 rounded-2xl font-bold text-lg shadow-lg shadow-blue-500/20 flex items-center justify-center gap-2 active:scale-95 transition-all">
                                <span className="material-symbols-outlined">call</span>
                                Llamar al Conductor
                            </button>
                        )}
                        <button onClick={handleOpenChat} className="w-14 bg-[#252A3A] hover:bg-[#2C3345] rounded-2xl flex items-center justify-center border border-white/5 active:scale-95 transition-all">
                            <span className="material-symbols-outlined text-white">chat_bubble</span>
                        </button>
                    </div>
                )}

                {/* Payment Confirmation (after trip is completed) */}
                {ride.status === 'completed' && !isDelivery && !submitted && (
                    <div className="mt-6 pt-6 border-t border-white/10">
                        <h3 className="text-center font-bold mb-2">Confirmación de pago</h3>
                        <RidePaymentAmount key={ride.id} price={ride.price} />

                        {!ride.payment_confirmed_by_user ? (
                            <div className="space-y-2">
                                <p className="text-xs text-gray-400 text-center mb-2">¿Cómo pagaste al conductor?</p>
                                <div className="grid grid-cols-3 gap-2">
                                    <button onClick={() => confirmPayment('pago_movil')} className="py-3 bg-blue-600 hover:bg-blue-700 rounded-xl text-white text-xs font-bold active:scale-95 transition-all">
                                        <span className="material-symbols-outlined block text-lg mb-1">qr_code_2</span>
                                        Pago Móvil
                                    </button>
                                    <button onClick={() => confirmPayment('efectivo')} className="py-3 bg-emerald-600 hover:bg-emerald-700 rounded-xl text-white text-xs font-bold active:scale-95 transition-all">
                                        <span className="material-symbols-outlined block text-lg mb-1">payments</span>
                                        Efectivo
                                    </button>
                                    <button onClick={() => confirmPayment('zelle')} className="py-3 bg-purple-600 hover:bg-purple-700 rounded-xl text-white text-xs font-bold active:scale-95 transition-all">
                                        <span className="material-symbols-outlined block text-lg mb-1">credit_card</span>
                                        Zelle
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className={`flex items-center justify-center gap-2 py-3 rounded-xl ${ride.payment_confirmed_by_driver ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>
                                <span className="material-symbols-outlined">{ride.payment_confirmed_by_driver ? 'verified' : 'hourglass_top'}</span>
                                <span className="text-sm font-bold">
                                    {ride.payment_confirmed_by_driver ? 'Pago confirmado por ambos' : 'Esperando al conductor...'}
                                </span>
                            </div>
                        )}
                    </div>
                )}

                {/* Rating if Completed */}
                {ride.status === 'completed' && !isDelivery && !submitted && (
                    <div className="mt-6 pt-6 border-t border-white/10">
                        <h3 className="text-center font-bold mb-4">Califica tu viaje</h3>
                        <div className="flex justify-center gap-4 mb-5">
                            {[1, 2, 3, 4, 5].map(star => (
                                <button key={star} onClick={() => setRating(star)} className={`text-3xl ${star <= rating ? 'text-yellow-400' : 'text-gray-600'}`}>★</button>
                            ))}
                        </div>
                        <button onClick={submitRating} className="w-full bg-white text-black py-3 rounded-xl font-bold">
                            Enviar calificación
                        </button>
                    </div>
                )}

                {/* Bottom Actions Bar */}
                <div className="flex justify-between items-center mt-6 pt-4 border-t border-white/5">
                    <button onClick={handleShare} className="flex flex-col items-center gap-1 text-gray-400 hover:text-white transition-colors">
                        <div className="w-10 h-10 rounded-full bg-[#252A3A] flex items-center justify-center"><span className="material-symbols-outlined text-lg">share</span></div>
                        <span className="text-[10px]">Compartir</span>
                    </button>
                    <button onClick={handleDestination} className="flex flex-col items-center gap-1 text-gray-400 hover:text-white transition-colors">
                        <div className="w-10 h-10 rounded-full bg-[#252A3A] flex items-center justify-center"><span className="material-symbols-outlined text-lg">location_on</span></div>
                        <span className="text-[10px]">Destino</span>
                    </button>
                    <button onClick={handleSOS} className="flex flex-col items-center gap-1 text-red-400 hover:text-red-300 transition-colors">
                        <div className="w-10 h-10 rounded-full bg-[#252A3A] flex items-center justify-center"><span className="material-symbols-outlined text-lg">sos</span></div>
                        <span className="text-[10px]">S.O.S</span>
                    </button>
                    <button onClick={() => setShowCancelModal(true)} className="flex flex-col items-center gap-1 text-gray-400 hover:text-white transition-colors">
                        <div className="w-10 h-10 rounded-full bg-[#252A3A] flex items-center justify-center"><span className="material-symbols-outlined text-lg">close</span></div>
                        <span className="text-[10px]">Cancelar</span>
                    </button>
                </div>

            </div>

            {/* Cancel Reason Modal */}
            {showCancelModal && (
                <div className="absolute inset-0 bg-[#0F1014] z-50 p-6 flex flex-col animate-in fade-in slide-in-from-bottom duration-300">
                    <div className="flex justify-between items-start mb-8">
                        <h2 className="text-2xl font-bold text-white max-w-[80%]">¿Por qué cancelaste el viaje?</h2>
                        <button onClick={() => setShowCancelModal(false)} className="p-2 bg-[#1A1E29] rounded-full">
                            <span className="material-symbols-outlined text-white">close</span>
                        </button>
                    </div>

                    <div className="flex-1 overflow-y-auto space-y-4 pr-2">
                        {cancelReasons.map((item, index) => (
                            <label key={index} className="flex items-center justify-between p-3 rounded-xl hover:bg-[#1A1E29] cursor-pointer group transition-colors">
                                <div className="flex items-center gap-4">
                                    <span className="material-symbols-outlined text-gray-400 group-hover:text-white transition-colors">{item.icon}</span>
                                    <span className="text-gray-300 text-lg group-hover:text-white transition-colors">{item.text}</span>
                                </div>
                                <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all ${selectedReason === item.text ? 'border-blue-500 bg-blue-500' : 'border-gray-600'}`}>
                                    {selectedReason === item.text && <span className="material-symbols-outlined text-white text-sm">check</span>}
                                </div>
                                <input
                                    type="radio"
                                    name="cancelReason"
                                    value={item.text}
                                    className="hidden"
                                    onChange={() => setSelectedReason(item.text)}
                                />
                            </label>
                        ))}
                    </div>

                    <button
                        onClick={handleCancelRide}
                        className={`w-full py-4 rounded-xl font-bold text-lg mt-6 transition-all ${selectedReason ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20' : 'bg-gray-700 text-gray-400 cursor-not-allowed'}`}
                        disabled={!selectedReason}
                    >
                        Listo
                    </button>
                </div>
            )}

            {/* Delivery Success Modal */}
            {showDeliverySuccessModal && (
                <div className="fixed inset-0 z-50 bg-[#0F1014]/90 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-300">
                    <div className="bg-[#1A1F2E] border border-emerald-500/20 rounded-3xl p-6 w-full max-w-md shadow-2xl relative overflow-hidden flex flex-col max-h-[90vh]">
                        {/* Glow effect in background */}
                        <div className="absolute -top-24 -left-24 w-48 h-48 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none"></div>
                        <div className="absolute -bottom-24 -right-24 w-48 h-48 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none"></div>

                        {/* Centered Check Icon */}
                        <div className="flex flex-col items-center text-center mt-4 mb-6">
                            <div className="relative mb-4">
                                <div className="absolute inset-0 bg-emerald-500/20 rounded-full animate-ping [animation-duration:2s]"></div>
                                <div className="w-20 h-20 bg-emerald-500/10 border border-emerald-500/30 rounded-full flex items-center justify-center relative z-10">
                                    <span className="material-symbols-outlined text-emerald-400 text-5xl animate-pulse">check_circle</span>
                                </div>
                            </div>
                            <h2 className="text-2xl font-black text-white tracking-tight">¡Envío Entregado!</h2>
                            <p className="text-gray-400 text-sm mt-1 max-w-[280px]">Tu paquete ha llegado a su destino y la entrega ha sido completada con éxito.</p>
                        </div>

                        {/* Scrollable details */}
                        <div className="flex-1 overflow-y-auto space-y-5 pr-1 py-1">
                            {/* Route Summary */}
                            <div className="bg-[#111520] border border-white/5 rounded-2xl p-4">
                                <h3 className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Detalles del Envío</h3>
                                <div className="space-y-3">
                                    <div className="flex items-start gap-3">
                                        <span className="material-symbols-outlined text-emerald-400 text-lg mt-0.5">location_on</span>
                                        <div>
                                            <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider">Origen</p>
                                            <p className="text-gray-200 text-sm leading-tight mt-0.5">{ride.pickup}</p>
                                        </div>
                                    </div>
                                    <div className="flex items-start gap-3">
                                        <span className="material-symbols-outlined text-red-400 text-lg mt-0.5">distance</span>
                                        <div>
                                            <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider">Destino</p>
                                            <p className="text-gray-200 text-sm leading-tight mt-0.5">{ride.dropoff}</p>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Driver Information */}
                            {driver && (
                                <div className="bg-[#111520] border border-white/5 rounded-2xl p-4 flex items-center gap-4">
                                    <div className="w-14 h-14 rounded-full bg-gray-700 bg-center bg-cover border border-white/10"
                                        style={{ backgroundImage: `url('${driver.avatar_url || "https://picsum.photos/200"}')` }}>
                                    </div>
                                    <div className="flex-1">
                                        <p className="text-[9px] text-gray-500 font-bold uppercase tracking-widest">Conductor Responsable</p>
                                        <h4 className="text-base font-bold text-white mt-0.5">{driver.full_name}</h4>
                                        <p className="text-xs text-gray-400 mt-0.5">{driver.vehicle_brand} {driver.vehicle_model} • {driver.vehicle_color}</p>
                                    </div>
                                    <div className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-[#1A1F2E] text-center shrink-0">
                                        <p className="text-[8px] text-gray-400 font-bold uppercase">PLACA</p>
                                        <p className="font-mono font-bold text-xs text-white tracking-widest mt-0.5">{driver.license_plate}</p>
                                    </div>
                                </div>
                            )}

                            {/* Proof of Delivery (POD) Image */}
                            {deliveryPodSignedUrl && (
                                <div className="bg-[#111520] border border-white/5 rounded-2xl p-4">
                                    <h3 className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
                                        <span className="material-symbols-outlined text-sm text-emerald-400">photo_camera</span>
                                        Prueba de Entrega (Foto)
                                    </h3>
                                    <div className="relative rounded-xl overflow-hidden border border-white/10 aspect-video bg-black/40 group cursor-pointer"
                                         onClick={() => window.open(deliveryPodSignedUrl, '_blank')}>
                                        <img src={deliveryPodSignedUrl} alt="Prueba de Entrega" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center gap-2">
                                            <span className="material-symbols-outlined text-white text-2xl">fullscreen</span>
                                            <span className="text-xs text-white font-bold">Ver pantalla completa</span>
                                        </div>
                                    </div>
                                </div>
                            )}
                            
                            {!deliveryPodSignedUrl && pickupPodSignedUrl && (
                                <div className="bg-[#111520] border border-white/5 rounded-2xl p-4">
                                    <h3 className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3 flex items-center gap-1.5">
                                        <span className="material-symbols-outlined text-sm text-emerald-400">photo_camera</span>
                                        Prueba de Recogida (Foto)
                                    </h3>
                                    <div className="relative rounded-xl overflow-hidden border border-white/10 aspect-video bg-black/40 group cursor-pointer"
                                         onClick={() => window.open(pickupPodSignedUrl, '_blank')}>
                                        <img src={pickupPodSignedUrl} alt="Prueba de Recogida" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center gap-2">
                                            <span className="material-symbols-outlined text-white text-2xl">fullscreen</span>
                                            <span className="text-xs text-white font-bold">Ver pantalla completa</span>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Ratings Component */}
                            <div className="bg-[#111520] border border-white/5 rounded-2xl p-4 text-center">
                                <h3 className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Calificar la Entrega</h3>
                                <div className="flex justify-center gap-4 mb-4">
                                    {[1, 2, 3, 4, 5].map(star => (
                                        <button
                                            key={star}
                                            type="button"
                                            onClick={() => setRating(star)}
                                            className="text-4xl focus:outline-none transition-all active:scale-90"
                                        >
                                            <span className={`transition-colors duration-200 ${star <= rating ? 'text-yellow-400' : 'text-gray-700'}`}>★</span>
                                        </button>
                                    ))}
                                </div>
                                <textarea
                                    value={feedback}
                                    onChange={(e) => setFeedback(e.target.value)}
                                    placeholder="Comentarios adicionales sobre el servicio..."
                                    rows={2}
                                    className="w-full bg-[#1A1F2E] border border-white/5 rounded-xl px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500/40 transition-colors"
                                />
                            </div>
                        </div>

                        {/* Submit button */}
                        <div className="mt-6">
                            <button
                                onClick={async () => {
                                    if (rating > 0) {
                                        // Save rating and redirect
                                        const { error } = await supabase
                                            .from('rides')
                                            .update({ rating, feedback })
                                            .eq('id', id);
                                        if (error) {
                                            console.error("Error submitting rating:", error);
                                        }
                                    }
                                    setSubmitted(true);
                                    setShowDeliverySuccessModal(false);
                                    navigate('/');
                                }}
                                className="w-full py-4 bg-emerald-500 hover:bg-emerald-600 text-white rounded-2xl font-black text-base shadow-lg shadow-emerald-500/20 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
                            >
                                <span className="material-symbols-outlined text-lg">check</span>
                                Terminar y Volver al Inicio
                            </button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
};

export default RideStatusPage;
