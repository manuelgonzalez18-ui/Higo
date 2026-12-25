import React from 'react';
import ReactDOM from 'react-dom/client';
import ErrorBoundary from '../components/ErrorBoundary';
import ClubBrowserApp from './ClubBrowserApp';
import '../index.css';

// Do not initialize the mobility root, GPS, FCM or active-ride recovery here.
ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <ErrorBoundary source="club-browser" fallback={() => <div className="hc-screen"><main className="hc">
            <h1>Higo Club</h1><p>No se pudo abrir esta pantalla.</p>
            <button onClick={() => window.location.assign('/club/')}>Volver al Club</button>
        </main></div>}>
            <ClubBrowserApp />
        </ErrorBoundary>
    </React.StrictMode>
);
