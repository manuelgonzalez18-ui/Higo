// Shared BCV quote client for rides and Higo Pay. Bound the entire read
// (including JSON) and release a failed in-flight promise for future attempts.
import { apiUrl } from '../utils/apiUrl.js';
import { readWithDeadline } from '../utils/readWithDeadline.mjs';

const LS_KEY = 'higo:bcv:lastGood';
const LS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const validRate = rate => Number.isFinite(Number(rate)) && Number(rate) > 0;

export function createBcvRateClient({
    fetcher = (...args) => fetch(...args),
    storage = () => globalThis.localStorage,
    now = Date.now,
    timeoutMs = 7000,
    dedupeMs = 30000,
} = {}) {
    let inflight = null;
    let recent = null;
    let recentUntil = 0;

    const loadLocalGood = () => {
        try {
            const raw = storage()?.getItem(LS_KEY);
            const parsed = raw && JSON.parse(raw);
            if (!validRate(parsed?.rate) || !Number.isFinite(parsed.savedAt)
                || now() - parsed.savedAt < 0 || now() - parsed.savedAt > LS_TTL_MS) return null;
            return {
                rate: Number(parsed.rate),
                source: (parsed.source || 'BCV') + ' (cache local)',
                fetchedAt: parsed.fetchedAt,
                cached: true,
                stale: true,
            };
        } catch {
            return null;
        }
    };
    const saveLocalGood = (data) => {
        try {
            storage()?.setItem(LS_KEY, JSON.stringify({
                rate: data.rate, source: data.source, fetchedAt: data.fetchedAt, savedAt: now(),
            }));
        } catch { /* localStorage optional */ }
    };

    return function getOfficialBcvRate() {
        if (inflight) return inflight;
        if (recent && now() < recentUntil) return Promise.resolve(recent);
        inflight = readWithDeadline(async signal => {
            const response = await fetcher(apiUrl('/api/bcv-rate.php'), {
                headers: { Accept: 'application/json' }, signal,
            });
            if (!response.ok) throw new Error('BCV_HTTP');
            const body = await response.json();
            if (!body?.ok || !validRate(body.rate)) throw new Error('BCV_UNAVAILABLE');
            return {
                rate: Number(body.rate), source: body.source || 'BCV',
                fetchedAt: body.fetchedAt, cached: !!body.cached, stale: !!body.stale,
            };
        }, timeoutMs).then(result => {
            if (!result.stale) {
                saveLocalGood(result);
                recent = result;
                recentUntil = now() + dedupeMs;
            }
            return result;
        }).catch(() => loadLocalGood()).finally(() => {
            // On failure the very next retry can make a fresh request.
            inflight = null;
        });
        return inflight;
    };
}

export const getOfficialBcvRate = createBcvRateClient();
