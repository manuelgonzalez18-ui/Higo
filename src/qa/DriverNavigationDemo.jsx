import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import DriverNavigationHud from '../components/driver/DriverNavigationHud';
import '../index.css';
import 'material-symbols/outlined.css';
import carMarker from '../../public/markers/car.png?url';
import motoMarker from '../../public/markers/moto.png?url';
import vanMarker from '../../public/markers/van.png?url';

const scenarios = [
    { maneuver: 'roundabout-right', instruction: 'En la rotonda, toma la segunda salida', distance: '850 m', speed: 36, duration: '18 min', remaining: '12.8 km', eta: '00:28' },
    { maneuver: 'turn-right', instruction: 'Gira a la derecha en la próxima vía', distance: '120 m', speed: 22, duration: '12 min', remaining: '8.2 km', eta: '00:22' },
    { maneuver: 'straight', instruction: 'Continúa por la vía principal', distance: '600 m', speed: 42, duration: '5 min', remaining: '3.1 km', eta: '00:15' },
];
const glyph = (name) => <span aria-hidden="true" className="material-symbols-outlined text-xl">{name}</span>;

function SchematicMap({ night, vehicle, step }) {
    const ref = useRef(null);
    useEffect(() => {
        const canvas = ref.current;
        const draw = () => {
            const rect = canvas.getBoundingClientRect();
            const density = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = rect.width * density;
            canvas.height = rect.height * density;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.scale(canvas.width / 400, canvas.height / 650);
            ctx.fillStyle = night ? '#142C32' : '#E2EEE8';
            ctx.fillRect(0, 0, 400, 650);
            ctx.fillStyle = night ? '#0E4555' : '#9CDDDF';
            ctx.beginPath(); ctx.moveTo(0, 30); ctx.bezierCurveTo(180, 50, 240, 170, 400, 135); ctx.lineTo(400, 200); ctx.bezierCurveTo(210, 240, 130, 120, 0, 115); ctx.closePath(); ctx.fill();
            const path = (pts, color, width) => { ctx.beginPath(); pts.forEach(([x,y], i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y)); ctx.strokeStyle=color; ctx.lineWidth=width; ctx.lineJoin='round'; ctx.lineCap='round'; ctx.stroke(); };
            const roads = [[[0,560],[400,470]],[[0,400],[400,270]],[[0,260],[228,315],[400,310]],[[90,650],[152,430],[145,280]],[[350,650],[260,520],[260,355],[325,270],[360,180]],[[30,650],[20,315],[90,230]],[[160,650],[190,560],[310,470]],[[230,650],[220,390],[255,355]],[[0,170],[80,230],[145,280]]];
            roads.forEach(road=>{path(road,night?'#0D2028':'#B5C8C3',14);path(road,night?'#41606A':'#FCFEFC',8);});
            ctx.strokeStyle=night?'#55757C':'#FAFCFA';ctx.lineWidth=13;ctx.beginPath();ctx.arc(260,355,30,0,Math.PI*2);ctx.stroke();
            const route = [[190,568],[191,518],[220,450],[230,390],[230,355],[236,339],[246,329],[260,325],[274,331],[285,343],[290,355],[306,325],[340,270],[360,180]];
            path(route,night?'#092A29':'#167565',13);path(route,'#36D9B5',8);
            ctx.font='12px system-ui';ctx.textAlign='center';ctx.fillStyle=night?'#B4CBD2':'#4E6971';ctx.fillText('Canal',210,145);ctx.fillText('Vía principal',110,352);ctx.fillText('Sector residencial',311,245);
            ctx.fillStyle='#36D9B5';ctx.beginPath();ctx.arc(360,180,8,0,Math.PI*2);ctx.fill();
        };
        const resize = new ResizeObserver(draw);resize.observe(canvas);draw();return()=>resize.disconnect();
    }, [night]);
    const [x,y]=[[225,420],[230,370],[290,355]][step];
    const marker = vehicle === 'moto' ? motoMarker : vehicle === 'camioneta' ? vanMarker : carMarker;
    return <><canvas ref={ref} aria-label="Mapa ficticio de prueba; no muestra calles ni ubicación reales" className="absolute inset-0 w-full h-full"/>
        <img src={marker} alt={vehicle + ' de prueba'} className="absolute w-14 h-14 object-contain drop-shadow-2xl pointer-events-none" style={{left: x/4+'%', top: y/6.5+'%', transform: 'translate(-50%, -50%) rotate(' + (vehicle==='moto'?0:step===2?-60:-90) + 'deg)'}}/></>;
}

function Demo() {
    const [night, setNight] = useState(true);
    const [vehicle, setVehicle] = useState('carro');
    const [step, setStep] = useState(0);
    const [voice, setVoice] = useState(true);
    const [details, setDetails] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const [notice, setNotice] = useState('');
    const [sampleAt, setSampleAt] = useState(() => Date.now());
    useEffect(() => { const timer = setInterval(() => setSampleAt(Date.now()), 1000); return () => clearInterval(timer); }, []);
    const sample = scenarios[step];
    const navInfo = { steps:[{ instruction:'Continúa', distance:{text:sample.distance} },{ instruction:sample.instruction, maneuver:sample.maneuver }] };
    return <main className="min-h-dvh bg-[#0A161C] text-white flex flex-col items-center p-3 sm:p-6 gap-3">
        <header className="w-full max-w-md flex items-center justify-between">
            <div><strong className="text-xl font-black text-[#36D9B5]">higo <span className="text-white">driver</span></strong><p className="text-xs text-slate-300">Simulación visual · sin GPS ni servicios reales</p></div>
            <button className="rounded-xl border border-white/20 px-3 py-2 text-sm" onClick={()=>setNight(!night)}>{night?'Día':'Noche'}</button>
        </header>
        <div className="w-full max-w-md flex gap-2" aria-label="Vehículo de prueba">
            {['carro','moto','camioneta'].map(v=><button key={v} aria-pressed={vehicle===v} onClick={()=>setVehicle(v)} className={`rounded-lg flex-1 py-2 text-sm capitalize font-bold ${vehicle===v?'bg-[#36D9B5] text-[#102522]':'bg-white/10 text-white'}`}>{v}</button>)}
        </div>
        <section className="relative isolate w-full max-w-md rounded-3xl overflow-hidden min-h-[590px] h-[72dvh] max-h-[780px] border border-white/15 shadow-2xl">
            <SchematicMap night={night} vehicle={vehicle} step={step}/>
            <div className="relative h-full flex flex-col justify-between p-3 pointer-events-none">
                <DriverNavigationHud navInfo={navInfo} currentLocation={{speedMps:sample.speed/3.6,measuredAt:sampleAt}} navStep={2} voiceEnabled={voice} onToggleVoice={()=>setVoice(!voice)} onDetails={()=>setDetails(true)}/>
                <button type="button" aria-label="Reiniciar simulación" className="self-end rounded-xl bg-[#102522] text-white p-3 pointer-events-auto border border-[#36D9B5]/40" onClick={()=>{setStep(0);setNotice('Simulación reiniciada');}}>{glyph('my_location')}</button>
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
            {details&&<div className="absolute inset-0 bg-black/70 z-20 flex items-center justify-center p-6"><div className="w-full bg-[#102522] rounded-xl p-5"><h2 className="font-bold text-lg">Viaje ficticio</h2><p className="text-sm text-slate-300 mt-2">Ruta dibujada para probar legibilidad, colores y controles. No calcula recorridos ni llama a servicios externos.</p><button className="w-full bg-[#36D9B5] text-[#102522] font-bold mt-4 rounded-lg py-2" onClick={()=>setDetails(false)}>Cerrar</button></div></div>}
        </section>
        <p role="status" className="text-sm text-slate-300 min-h-5">{notice || 'Prueba los controles sin generar llamadas, alertas ni solicitudes a Google.'}</p>
    </main>;
}
createRoot(document.getElementById('root')).render(<Demo/>);
