import React, { useState } from 'react';
import { local, money, vehicles } from './rules.mjs';

const referencePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function ReceiptLookup({venue, execute, admin = false}) {
    const [reference, setReference] = useState('');
    const [rows, setRows] = useState(null);
    const [error, setError] = useState('');
    async function search(e) {
        e.preventDefault();
        const ref = reference.trim();
        setRows(null);
        setError('');
        if ((admin || ref) && !referencePattern.test(ref)) {
            setError('Ingresa la referencia completa del canje.');
            return;
        }
        const result = await execute('receipts', {venue, reference:ref || null});
        if (result) setRows(result.receipts || []);
    }
    return <div className="hc-receipts">
        <h3>{admin ? 'Buscar comprobante' : 'Historial de entregas de esta sede'}</h3>
        <p>{admin ? 'Consulta la referencia que aparece en el historial del conductor o del aliado.' : 'Consulta los últimos 30 canjes confirmados o recupera un comprobante por su referencia.'}</p>
        <form onSubmit={search}>
            <label>Referencia {admin ? 'del canje' : '(opcional)'}
                <input aria-label="Referencia del canje" value={reference} onChange={e => {setReference(e.target.value); setRows(null); setError('');}} required={admin} maxLength={36} placeholder="Referencia completa" autoComplete="off" />
            </label>
            <button>{admin ? 'Buscar referencia' : 'Consultar historial'}</button>
        </form>
        {error && <p role="alert">{error}</p>}
        {rows && (rows.length ? rows.map(row => <article className="hc-item" key={row.id}>
            <b>{row.title} · {vehicles[row.vehicle] || row.vehicle}</b>
            <p>{row.shop} · {row.municipality}</p>
            <p>{local(row.redeemed_at)} · Entrega confirmada</p>
            <p>{row.kind === 'event' ? 'Entrada patrocinada' : 'Cobrado en caja ' + money(row.price-row.saving)} · Ahorro {money(row.saving)}{admin && row.subsidy != null && ' · Aporte Higo ' + money(row.subsidy)}</p>
            <small className="hc-reference">Referencia {row.id}</small>
        </article>) : <p role="status">No hay comprobantes confirmados para esta consulta.</p>)}
    </div>;
}
