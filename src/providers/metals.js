import { ApiError } from '../middleware.js';
import { scaled, purities } from '../services/pricing.js';

export function createMetalsProvider(apiKey, referencePurity, fetcher = fetch) {
  return { async fetchRate() {
    if (!apiKey) throw new ApiError(503, 'Gold rate provider is not configured');
    if (!purities.includes(referencePurity)) throw new ApiError(503, 'Provider reference purity must be explicitly configured and verified');
    const url = new URL('https://api.metals.dev/v1/metal/authority');
    url.search = new URLSearchParams({ api_key: apiKey, authority: 'ibja', currency: 'INR', unit: 'g' });
    let response, body;
    try { response = await fetcher(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) }); body = await response.json(); }
    catch { throw new ApiError(502, 'Gold rate provider could not be reached'); }
    const providerAt = new Date(body?.timestamp);
    if (!response.ok || body?.status !== 'success' || body.authority !== 'ibja' || body.currency !== 'INR' || body.unit !== 'g' || !Number.isFinite(providerAt.getTime()) || !Number.isFinite(Number(body.rates?.ibja_gold)) || Number(body.rates.ibja_gold) <= 0) throw new ApiError(502, 'Provider returned an invalid IBJA INR/g quotation');
    return { ratePaise: Number(scaled(body.rates.ibja_gold, 2, 'Provider rate', true)), providerAt, authority: 'ibja', purity: referencePurity, currency: 'INR', unit: 'g', source: 'Metals.Dev / IBJA', estimated: false };
  } };
}
