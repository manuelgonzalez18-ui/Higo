import React, { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { clubEnabled } from './config';
import { clubLoginDestination } from './entry.mjs';
import { useHigoSessionWatcher } from '../hooks/useHigoSessionWatcher';
import { ToastProvider } from '../components/Toast';
import './club.css';

const AuthPage = lazy(() => import('../pages/AuthPage'));
const ClubPage = lazy(() => import('./ClubPage'));
const AllyEnrollment = lazy(() => import('./AllyEnrollment'));
const AllyWelcomePage = lazy(() => import('./AllyEnrollment').then(m => ({default:m.AllyWelcomePage})));

function ClubLoginOnly() {
    const target = new URLSearchParams(useLocation().search).get('club');
    return clubLoginDestination(clubEnabled, target)
        ? <AuthPage />
        : <Navigate to="/auth?club=beneficios" replace />;
}

export function ClubBrowserRoutes() {
    return <Routes>
        <Route path="/club" element={<ClubPage key="catalog" view="catalog" />} />
        <Route path="/club/aliados" element={<ClubPage key="stores" view="stores" />} />
        <Route path="/club/invitacion" element={<AllyEnrollment />} />
        <Route path="/club/bienvenida" element={<AllyWelcomePage />} />
        <Route path="/auth" element={<ClubLoginOnly />} />
        <Route path="*" element={<Navigate to="/club" replace />} />
    </Routes>;
}

function ActiveClubBrowserApp() {
    useHigoSessionWatcher({clubOnly:true});
    return <ToastProvider><HashRouter>
        <Suspense fallback={<div className="hc-screen"><main className="hc"><p role="status">Cargando Higo Club…</p></main></div>}>
            <ClubBrowserRoutes />
        </Suspense>
    </HashRouter></ToastProvider>;
}

export default function ClubBrowserApp() {
    if (!clubEnabled) return <div className="hc-screen"><main className="hc">
        <h1>Higo Club</h1><p role="status">El Club no está disponible en este momento. Intenta más tarde.</p>
    </main></div>;
    return <ActiveClubBrowserApp />;
}

