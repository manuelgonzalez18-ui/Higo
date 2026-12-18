const money = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateFormat = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 8 });

export function rideBcv(price, quote) {
    const rate = Number(quote?.rate);
    const usd = Number(price);
    if (quote?.stale || !Number.isFinite(rate) || rate <= 0 ||
        price == null || price === '' || !Number.isFinite(usd) || usd < 0) return null;
    // Convert exactly the USD amount shown on the payment screen.
    const total = Number(usd.toFixed(2)) * rate;
    if (!Number.isFinite(total)) return null;
    return { total: money.format(total), rate: rateFormat.format(rate) };
}
