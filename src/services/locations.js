import { readFile } from 'node:fs/promises';
import { State, City } from '../models.js';

const slug = value => value.trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export { slug as locationSlug };
export async function importIndiaLocations() {
  const regions = JSON.parse(await readFile(new URL('../../fixtures/locations-india.json', import.meta.url), 'utf8'));
  const existingStates = await State.find();
  const findState = (region, rows) => rows.find(s => s.seedKey === `locations:state:${slug(region.name)}` || s.code === slug(region.name) || s.name.toLowerCase() === region.name.toLowerCase());
  const missing = regions.filter(region => !findState(region, existingStates));
  const stateResult = missing.length ? await State.bulkWrite(missing.map(region => ({ updateOne: { filter: { code: slug(region.name) }, update: { $setOnInsert: { name: region.name, code: slug(region.name), kind: region.kind, active: true, seedKey: `locations:state:${slug(region.name)}` } }, upsert: true } }))) : null;
  const states = await State.find(), cities = await City.find();
  const inserts = [];
  for (const region of regions) {
    const code = slug(region.name), seedKey = `locations:state:${code}`;
    const state = findState(region, states);
    if (!state) throw new Error(`Location import state missing: ${seedKey}`);
    if (state.deletedAt) continue;
    for (const city of region.cities) {
      const citySlug = slug(city.name), key = `locations:city:${code}/${citySlug}`;
      if (cities.some(c => c.seedKey === key || String(c.stateId) === state.id && (c.slug === citySlug || c.name.toLowerCase() === city.name.toLowerCase()))) continue;
      inserts.push({ updateOne: { filter: { stateId: state._id, slug: citySlug }, update: { $setOnInsert: { name: city.name, location: { type: 'Point', coordinates: [city.lng, city.lat] }, approximate: true, active: true, seedKey: key } }, upsert: true } });
    }
  }
  const cityResult = inserts.length ? await City.bulkWrite(inserts) : null;
  return { statesAdded: stateResult?.upsertedCount || 0, citiesAdded: cityResult?.upsertedCount || 0 };
}
