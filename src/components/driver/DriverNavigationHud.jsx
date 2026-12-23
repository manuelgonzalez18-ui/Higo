import React, { useEffect, useState } from 'react';
import { navigationCue, speedKmh } from '../../utils/driverNavigationPreview';

export default function DriverNavigationHud({ navInfo, currentLocation, isWaiting, navStep, voiceEnabled, onToggleVoice, onDetails }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const speed = speedKmh(currentLocation, Math.max(now, currentLocation?.measuredAt || 0));
    const cue = isWaiting
        ? { icon: 'location_on', instruction: 'Esperando al pasajero', distance: null }
        : navigationCue(navInfo);

    return (
        <section aria-label="Navegación Higo" className="w-full max-w-md mx-auto bg-[#102522]/95 rounded-2xl border border-[#36D9B5]/30 shadow-xl pointer-events-auto overflow-hidden">
            <div className="flex items-center gap-3 p-3 min-w-0">
                <div className="w-14 h-14 rounded-xl bg-[#36D9B5] text-[#102522] flex items-center justify-center shrink-0">
                    <span aria-hidden="true" className="material-symbols-outlined text-4xl">{cue.icon}</span>
                </div>
                <div className="flex-1 min-w-0 text-left">
                    <div className="text-[#78E9CB] font-bold text-lg tabular-nums">
                        {cue.distance ? `En aprox. ${cue.distance}` : (navStep === 1 ? 'Recogida' : 'Destino')}
                    </div>
                    <h2 className="font-bold text-white text-base leading-snug break-words">{cue.instruction}</h2>
                </div>
            </div>
            <div className="flex items-center gap-2 px-3 py-2 border-t border-[#36D9B5]/15">
                <div className="flex items-baseline gap-1 mr-auto" aria-label={speed === null ? 'Velocidad no disponible' : 'Velocidad GPS'}>
                    <span className="font-bold text-white text-xl tabular-nums">{speed ?? '—'}</span>
                    <span className="text-xs text-[#A8C4BE]">km/h</span>
                </div>
                <button type="button" aria-label={voiceEnabled ? 'Silenciar navegación' : 'Activar voz'} aria-pressed={voiceEnabled} onClick={onToggleVoice}
                    className="w-11 h-11 rounded-xl bg-white/10 flex items-center justify-center text-white">
                    <span className="material-symbols-outlined">{voiceEnabled ? 'volume_up' : 'volume_off'}</span>
                </button>
                <button type="button" aria-label="Detalles del viaje" onClick={onDetails}
                    className="w-11 h-11 rounded-xl bg-white/10 flex items-center justify-center text-white">
                    <span className="material-symbols-outlined">assignment</span>
                </button>
            </div>
        </section>
    );
}
