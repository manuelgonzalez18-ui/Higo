import React, { useEffect, useState } from 'react';
import { getOfficialBcvRate } from '../services/bcv';
import { rideBcv } from '../utils/rideBcv.mjs';

export default function RideBcvAmount({ price }) {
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
        <div className="text-center" aria-live="polite">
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

