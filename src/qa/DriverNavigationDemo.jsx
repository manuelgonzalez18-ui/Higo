import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import DriverNavigationHud from '../components/driver/DriverNavigationHud';
import '../index.css';
import 'material-symbols/outlined.css';
import { getNavigationVehicleMarker } from '../assets/navigationMarkers';
import { resolveNavigationVehicleKind, resolveVehicleMarkerRotation } from '../utils/vehicleMarkerRotation';
import satelliteScene from './navigation-aerial.webp?url';

const scenarios = [
    { maneuver: 'roundabout-right', instruction: 'En la rotonda, toma la segunda salida', distance: '850 m', speed: 36, duration: '18 min', remaining: '12.8 km', eta: '00:28' },
    { maneuver: 'turn-right', instruction: 'Gira a la derecha en la próxima vía', distance: '120 m', speed: 22, duration: '12 min', remaining: '8.2 km', eta: '00:22' },
    { maneuver: 'straight', instruction: 'Continúa por la vía principal', distance: '600 m', speed: 42, duration: '5 min', remaining: '3.1 km', eta: '00:15' },
];
const glyph = (name) => <span aria-hidden="true" className="material-symbols-outlined text-xl">{name}</span>;

function SchematicMap({ satellite, vehicle, step }) {
    const ref = useRef(null);
    useEffect(() => {
        const canvas = ref.current;
        const scene = satellite ? new Image() : null;
        const draw = () => {
            const rect = canvas.getBoundingClientRect();
            const density = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = rect.width * density;
            canvas.height = rect.height * density;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.scale(canvas.width / 400, canvas.height / 650);
            const aerialReady = scene?.complete && scene.naturalWidth > 0;
            if (aerialReady) {
                ctx.drawImage(scene, 0, 0, 400, 650);
                ctx.fillStyle = 'rgba(10, 18, 30, 0.22)';
                ctx.fillRect(0, 0, 400, 650);
            } else {
                ctx.fillStyle = '#172033';
                ctx.fillRect(0, 0, 400, 650);
                ctx.fillStyle = '#193D68';
                ctx.beginPath(); ctx.moveTo(0, 30); ctx.bezierCurveTo(180, 50, 240, 100, 400, 55); ctx.lineTo(400, 125); ctx.bezierCurveTo(210, 200, 130, 125, 0, 110); ctx.closePath(); ctx.fill();
            }
            const path = (pts, color, width) => { ctx.beginPath(); pts.forEach(([x,y], i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y)); ctx.strokeStyle=color; ctx.lineWidth=width; ctx.lineJoin='round'; ctx.lineCap='round'; ctx.stroke(); };
            const roads = [[[0,478],[130,521],[242,542]],[[230,650],[239,520],[251,425]],[[0,302],[130,341],[226,371]],[[295,381],[400,400]],[[257,338],[256,256],[245,156]],[[253,257],[128,255],[0,105]],[[256,256],[305,240],[400,218]]];
            if (!aerialReady) {
                roads.forEach(road=>{path(road,'#0F172A',14);path(road,'#40516B',8);});
                ctx.strokeStyle='#64748B';ctx.lineWidth=13;ctx.beginPath();ctx.ellipse(260,381,37,43,0,0,Math.PI*2);ctx.stroke();
            }
            const route = [[238,585],[242,527],[245,480],[250,440],[254,424],[275,419],[290,408],[296,389],[295,369],[285,351],[269,340],[260,333],[257,300],[257,263],[266,248],[290,242],[330,233],[369,226]];
            path(route,aerialReady?'rgba(25,16,37,0.94)':'#31204A',14);path(route,'#8A2BE2',8);
            if (!aerialReady) { ctx.font='12px system-ui';ctx.textAlign='center';ctx.fillStyle='#CBD5E1';ctx.fillText('Canal',210,145);ctx.fillText('Vía principal',110,352);ctx.fillText('Sector residencial',311,245); }
            ctx.fillStyle='#8A2BE2';ctx.beginPath();ctx.arc(369,226,7,0,Math.PI*2);ctx.fill();
        };
        if (scene) { scene.onload = draw; scene.src = satelliteScene; }
        const resize = new ResizeObserver(draw);resize.observe(canvas);draw();return()=>{resize.disconnect(); if (scene) scene.onload = null;};
    }, [satellite]);
    const [x,y]=[[250,440],[275,419],[295,369]][step];
    const marker = getNavigationVehicleMarker(vehicle);
    const bearing = [0, 60, -20][step];
    const rotation = resolveVehicleMarkerRotation({ heading: bearing, type: vehicle, navigationPreview: true });
    return <><canvas ref={ref} aria-label={satellite?'Vista aérea ilustrativa de un lugar ficticio':'Mapa esquemático de prueba; no muestra calles ni ubicación reales'} className="absolute inset-0 w-full h-full"/>
        <img src={marker.src} alt={vehicle + ' de prueba'} className="absolute w-[68px] h-[68px] object-contain drop-shadow-[0_2px_3px_rgba(0,0,0,0.8)] pointer-events-none" style={{left: x/4+'%', top: y/6.5+'%', transform: 'translate(-50%, -50%) rotate(' + rotation + 'deg)'}}/></>;
}

function Demo() {
    const [satellite, setSatellite] = useState(true);
    const vehicle = resolveNavigationVehicleKind(new URLSearchParams(window.location.search).get('vehicle'));
    const [step, setStep] = useState(0);
    const [voice, setVoice] = useState(true);
    const [details, setDetails] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [notice, setNotice] = useState('');
    const [sampleAt, setSampleAt] = useState(() => Date.now());
    useEffect(() => { const timer = setInterval(() => setSampleAt(Date.now()), 1000); return () => clearInterval(timer); }, []);
    const sample = scenarios[step];
    const navInfo = { steps:[{ instruction:'Continúa', distance:{text:sample.distance} },{ instruction:sample.instruction, maneuver:sample.maneuver }] };
    return <main className="min-h-[560px] h-dvh bg-[#020617] text-white flex flex-col items-center sm:p-4">
        <section className="relative isolate w-full max-w-md flex-1 min-h-0 overflow-hidden sm:rounded-3xl sm:border sm:border-white/15 sm:shadow-2xl">
            <SchematicMap satellite={satellite} vehicle={vehicle} step={step}/>
            <div className="relative h-full flex flex-col justify-between p-3 pointer-events-none">
                <DriverNavigationHud navInfo={navInfo} currentLocation={{lat:0,lng:0,speedMps:sample.speed/3.6,measuredAt:sampleAt}} navStep={2} voiceEnabled={voice} onToggleVoice={()=>setVoice(!voice)} onDetails={()=>setDetails(true)}/>
                <div className="self-end flex flex-col gap-2 mt-2 pointer-events-auto">
                    <button type="button" aria-label={satellite?'Cambiar a mapa vial':'Cambiar a vista satelital ilustrativa'} title={satellite?'Mapa vial':'Vista satelital ilustrativa'} className="rounded-xl bg-[#0F172A] text-white w-12 h-12 flex items-center justify-center border border-blue-500/40" onClick={()=>setSatellite(!satellite)}>{glyph(satellite?'map':'layers')}</button>
                    <button type="button" aria-label="Reiniciar simulación" className="rounded-xl bg-[#0F172A] text-white w-12 h-12 flex items-center justify-center border border-blue-500/40" onClick={()=>{setStep(0);setNotice('Simulación reiniciada');}}>{glyph('my_location')}</button>
                </div>
                <div className="mt-auto bg-[#0F172A]/95 rounded-2xl p-3 border border-white/10 pointer-events-auto">
                    <button type="button" aria-expanded={expanded} aria-label="Ampliar o reducir datos de prueba" onClick={()=>setExpanded(!expanded)} className="w-full flex justify-center py-2"><span className="h-1.5 w-12 rounded-full bg-slate-600"/></button>
                    <div className="flex gap-2 items-center mb-2">
                        <div className="min-w-0 flex-1"><strong>Pasajero de prueba</strong><p className="text-xs text-slate-400 capitalize">{vehicle}</p></div>
                        {['call','chat_bubble','e911_emergency'].map((action,i)=><button key={action} onClick={()=>setNotice(['Llamada simulada','Chat simulado','SOS simulado: no se envió ninguna alerta'][i])} aria-label={['Llamada de prueba','Chat de prueba','SOS de prueba'][i]} className={`w-11 h-11 rounded-xl flex items-center justify-center ${i===2?'bg-red-900/60 text-red-300':'bg-slate-800'}`}>{glyph(action)}</button>)}
                    </div>
                    <div className="grid grid-cols-3 text-sm text-center gap-1 mb-2">{[[sample.duration,'Tiempo'],[sample.remaining,'Distancia'],[sample.eta,'Llegada']].map(([value,label])=><div key={label}><strong>{value}</strong>{expanded&&<div className="text-xs text-slate-400">{label}</div>}</div>)}</div>
                    <button className="w-full bg-blue-600 text-white rounded-xl py-3 font-bold" onClick={()=>{setStep((step+1)%scenarios.length);setNotice('Avanzó la maniobra de prueba');}}>Simular siguiente maniobra {glyph('arrow_forward')}</button>
                </div>
            </div>
            {details&&<div className="absolute inset-0 bg-black/70 z-20 flex items-center justify-center p-6"><div className="w-full bg-[#0F172A] rounded-xl p-5"><h2 className="font-bold text-lg">Viaje ficticio</h2><p className="text-sm text-slate-300 mt-2">Ruta dibujada sobre una vista aérea ficticia para probar legibilidad, colores y controles. No corresponde a calles reales ni calcula recorridos o llama a servicios externos.</p><button className="w-full bg-blue-600 text-white font-bold mt-4 rounded-lg py-2" onClick={()=>setDetails(false)}>Cerrar</button></div></div>}
        </section>
        <footer className="w-full max-w-md shrink-0 text-center text-[11px] leading-4 text-slate-400 px-3 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
            <p>Simulación visual · imagen ficticia · sin GPS</p>
            {notice && <p role="status" className="text-slate-300">{notice}</p>}
        </footer>
    </main>;
}
createRoot(document.getElementById('root')).render(<Demo/>);
