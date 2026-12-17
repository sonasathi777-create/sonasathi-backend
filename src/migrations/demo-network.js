import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadFixture, stableId, slugify } from './catalogue.js';
import { calculatePrice } from '../services/pricing.js';
import { jewelleryPhotographs, planJewelleryPhotoRepair } from './jewellery-photos.js';
import { State, City, User, Shop, Product, Category, MediaAsset } from '../models.js';

export const networkSource = 'demo-network-v1';
const digest = data => createHash('sha256').update(data).digest('hex');
function base(kind, key) {
  const seedKey = `${networkSource}:${kind}:${key}`;
  return { _id: stableId(seedKey), seedKey, source: networkSource, legacyId: `${kind}:${key}`, isDemo: true };
}
export function avatarSvg(index) {
  const palettes = [['#194b43','#d9a980','#33251f'],['#56426b','#a86e48','#201a19'],['#8b503b','#edc29a','#443027'],['#28556a','#bd895d','#241d1b']];
  const [coat, skin, hair] = palettes[index % palettes.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><title>Demo owner ${index + 1}: fictional illustrated avatar</title><rect width="256" height="256" rx="128" fill="#f3e8d4"/><path d="M33 256v-30c0-72 190-72 190 0v30" fill="${coat}"/><path d="M104 160v28q24 25 48 0v-28" fill="${skin}"/><ellipse cx="128" cy="107" rx="49" ry="64" fill="${skin}"/><path d="M79 111q-21-91 49-91 73 2 49 91l-10-51q-41 24-76 0z" fill="${hair}"/><circle cx="109" cy="111" r="4" fill="#33251f"/><circle cx="147" cy="111" r="4" fill="#33251f"/><path d="M113 143q15 12 30 0" stroke="#70412e" stroke-width="4" fill="none"/><path d="M94 191q34 40 68 0" fill="none" stroke="#d1a743" stroke-width="5"/><circle cx="128" cy="218" r="7" fill="#d1a743"/><text x="128" y="246" text-anchor="middle" font-size="12" font-family="sans-serif" fill="white">DEMO ${String(index + 1).padStart(3, '0')}</text></svg>`;
}
export async function buildDemoNetwork(rootFolder = 'sonasathi') {
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(rootFolder)) throw new Error('Invalid media root');
  const { fixture, sourceHash } = await loadFixture();
  const locations = JSON.parse(await readFile(new URL('../../fixtures/locations-india.json', import.meta.url), 'utf8'));
  const local = new Map(fixture.assets.map(asset => [asset.path, asset]));
  const assets = new Map(), records = { User: [], Shop: [], Product: [], Category: [] }, cityCoverage = [];
  function addAsset(path) {
    const asset = local.get(path);
    if (!asset) return null; // No arbitrary remote download in this migration.
    if (!assets.has(asset.sha256)) assets.set(asset.sha256, { key: asset.sha256, sourcePath: path, sha256: asset.sha256, bytes: asset.bytes, ownerType: 'platform', ownerId: String(stableId(`demo-shared:${asset.sha256}`)), folder: `${rootFolder}/demo-network/shared`, publicId: `${rootFolder}/demo-network/shared/${asset.sha256}` });
    return asset.sha256;
  }
  for (const c of fixture.storefront.categories) records.Category.push({ ...base('category', c.slug), name: c.name, slug: c.slug, active: true, artwork: c.image, assetKey: addAsset(c.image) });
  const pool = fixture.storefront.products.filter(p => local.has(p.image));
  const firstNames = ['Aarav','Diya','Arjun','Ananya','Rohan','Meera','Kabir','Isha','Vikram','Nisha','Aditya','Kavya'];
  const surnames = ['Mehta','Shah','Rao','Sen','Kapoor','Iyer','Patel','Das','Nair','Verma','Joshi','Sinha','Roy'];
  let ownerIndex = 0;
  for (const region of locations) for (const city of region.cities) {
    const cityKey = `${slugify(region.name)}/${slugify(city.name)}`;
    cityCoverage.push({ state: region.name, city: city.name, jewellers: 2, shops: 4, products: 40 });
    for (let ownerNumber = 1; ownerNumber <= 2; ownerNumber++, ownerIndex++) {
      const ownerKey = `${cityKey}/${ownerNumber}`, owner = base('owner', ownerKey);
      const name = `${firstNames[ownerIndex % firstNames.length]} ${surnames[Math.floor(ownerIndex / firstNames.length) % surnames.length]} (Demo)`;
      const svg = avatarSvg(ownerIndex), avatarHash = digest(svg);
      assets.set(avatarHash, { key: avatarHash, sha256: avatarHash, bytes: Buffer.byteLength(svg), svg, ownerType: 'profile', ownerId: String(owner._id), folder: `${rootFolder}/jewellers/${owner._id}/profile`, publicId: `${rootFolder}/jewellers/${owner._id}/profile/demo-avatar-${avatarHash}` });
      records.User.push({ ...owner, name, email: `demo-owner-${String(ownerIndex + 1).padStart(3, '0')}@example.invalid`, role: 'jeweller', status: 'active', emailVerified: false, provisioningStatus: 'pending', portraitKey: avatarHash });
      for (let branch = 1; branch <= 2; branch++) {
        const shop = base('shop', `${ownerKey}/${branch}`);
        const banner = Object.values(fixture.storefront.banners).find(path => local.has(path));
        records.Shop.push({ ...shop, featured: branch === 1, jewellerId: owner._id, shopName: `${city.name} ${ownerNumber === 1 ? 'Sona Heritage' : 'Ratna Collection'} — Demo Store ${branch}`, slug: `demo-${slugify(region.name)}-${slugify(city.name)}-${ownerNumber}-${branch}`, ownerName: name, state: region.name, city: city.name, address: `Demo Unit ${ownerNumber}${branch}, Fictional Railway Station Market, ${city.name}, ${region.name}. Illustrative address only; no real shop or station premises claimed.`, stationLandmark: 'Fictional railway-station market landmark', coordinateAccuracy: 'approximate', location: { type: 'Point', coordinates: [city.lng + (branch - 1) * 0.004, city.lat + (branch - 1) * 0.004] }, status: 'active', description: 'Fictional demo store. Owner portrait, station-area address, catalogue and prices are illustrative. No real booking or stock claim.', portraitIsIllustration: true, portraitKey: avatarHash, bannerKey: addAsset(banner) });
        for (let number = 0; number < 10; number++) {
          // Both stores reuse a ten-design owner collection; each listing retains its own shop ID.
          const source = pool[(ownerIndex * 10 + number) % pool.length];
          const imageKeys = [source.image, source.alternateImage].map(addAsset).filter(Boolean);
          const product = { ...base('product', `${ownerKey}/${branch}/${number}`), jewellerId: owner._id, shopId: shop._id, name: source.name, category: source.category, sourceProductRef: `storefront:${source.id}`, slug: `demo-${shop._id}-${number}`, purity: source.purity, weight: Number(source.weight) || 0, metal: source.metal, actualPrice: source.price, offerAmount: 0, status: 'published', availability: 'available', pricingMode: 'manual', description: 'Sample design reused from the existing demo catalogue. Illustrative price and specifications; not real stock.', images: [], imageKeys };
          product.priceSnapshot = calculatePrice(product, null, new Date(fixture.capturedAt));
          records.Product.push(product);
        }
      }
    }
  }
  const entries = [...assets.values()].sort((a, b) => a.key.localeCompare(b.key));
  const manifestHash = digest(JSON.stringify({ sourceHash, rootFolder, cityCoverage, entries, records }));
  return { version: 1, source: networkSource, sourceHash, manifestHash, counts: Object.fromEntries(Object.entries(records).map(([key, rows]) => [key, rows.length])), cities: cityCoverage.length, plannedUploads: entries.length, uploadBytes: entries.reduce((n, a) => n + a.bytes, 0), sharedDemoAssets: entries.filter(e => e.ownerType === 'platform').length, portraits: entries.filter(e => e.ownerType === 'profile').length, requiresIndexChangeApproval: true, requiresTransferApproval: true, records, entries, cityCoverage };
}

export async function inspectShopOwnerIndex() {
  let indexes;
  try { indexes = await Shop.collection.indexes(); } catch (error) { if (error.code === 26) return []; throw error; }
  return indexes.filter(i => Object.keys(i.key).length === 1 && i.key.jewellerId === 1).map(i => ({ name: i.name, unique: Boolean(i.unique) }));
}
export async function allowMultipleShops({ approved = false } = {}) {
  const indexes = await inspectShopOwnerIndex();
  if (indexes.some(i => i.unique) && !approved) throw new Error('Explicit approval required to replace the shop-owner unique index');
  // Create the replacement lookup before dropping the exact inspected uniqueness constraint.
  await Shop.collection.createIndex({ jewellerId: 1, _id: 1 }, { name: 'shop_owner_lookup_v2' });
  for (const index of indexes.filter(i => i.unique)) await Shop.collection.dropIndex(index.name);
  return inspectShopOwnerIndex();
}

export async function validateDemoLocations(plan) {
  const states = await State.find({ active: true, deletedAt: { $exists: false } }), cities = await City.find({ active: true, deletedAt: { $exists: false } });
  for (const entry of plan.cityCoverage) {
    const state = states.find(s => s.name === entry.state);
    if (!state || !cities.some(c => String(c.stateId) === state.id && c.name === entry.city)) throw new Error('Planned state/city is unavailable; regenerate the reviewed plan');
  }
  return { states, cities };
}
export async function validateDemoRecords(plan) {
  const models = { User, Shop, Product, Category };
  for (const [kind, rows] of Object.entries(plan.records)) for (const row of rows) {
    const doc = Object.fromEntries(Object.entries(row).filter(([key]) => !['imageKeys','portraitKey','bannerKey','assetKey'].includes(key)));
    await new models[kind](doc).validate();
  }
}
export function demoTarget(env) {
  if (env.NODE_ENV === 'production' || !['development','test','staging'].includes(env.SEED_ENVIRONMENT)) throw new Error('Explicit non-production environment required');
  if (!env.SEED_MONGODB_URI || !env.DEMO_DATABASE_NAME || !/^[a-zA-Z0-9_-]+$/.test(env.DEMO_DATABASE_NAME)) throw new Error('Explicit URI and database name required');
  const uri = new URL(env.SEED_MONGODB_URI);
  if (!['mongodb:', 'mongodb+srv:'].includes(uri.protocol)) throw new Error('Invalid MongoDB scheme');
  if (uri.pathname !== '/' && uri.pathname !== '' && decodeURIComponent(uri.pathname.slice(1)) !== env.DEMO_DATABASE_NAME) throw new Error('Database name differs from URI');
  const fingerprint = digest(`${uri.hostname}/${env.DEMO_DATABASE_NAME}`).slice(0, 16);
  if (env.APPROVED_DEMO_TARGET !== fingerprint) throw new Error('Exact non-production target approval is required');
  return { uri: env.SEED_MONGODB_URI, dbName: env.DEMO_DATABASE_NAME, fingerprint };
}
export async function insertDemoNetwork(plan, mediaUrls, loadPhotos = jewelleryPhotographs) {
  const mapped = new Map(mediaUrls);
  if (plan.entries.some(entry => !mapped.has(entry.key))) throw new Error('All reviewed images must have completed Cloudinary URLs before inserting listings');
  const collections = { User, Shop, Product, Category }, ids = new Map();
  const { states, cities } = await validateDemoLocations(plan);
  const photoPlan = planJewelleryPhotoRepair(
    plan.records.Product.map(p => ({ ...p, images: p.imageKeys.map(key => mapped.get(key)) })),
    plan.records.Category,
    plan.entries.filter(e => e.ownerType === 'platform').map(e => ({ hash: e.sha256, format: e.sourcePath.split('.').at(-1).toLowerCase(), secureUrl: mapped.get(e.key), status: 'active' })),
    await loadPhotos(),
  );
  const productPhotos = new Map(photoPlan.productChanges.map(p => [p.id, p.after]));
  const categoryPhotos = new Map(photoPlan.categoryChanges.map(c => [c.id, c.after]));
  const report = { inserted: {}, skipped: {} };
  for (const [kind, rows] of Object.entries(plan.records).sort(([a], [b]) => ['Category','User','Shop','Product'].indexOf(a) - ['Category','User','Shop','Product'].indexOf(b))) {
    const documents = [];
    for (const original of rows) {
      const { imageKeys, portraitKey, bannerKey, assetKey, ...doc } = original;
      if (kind === 'Category') {
        const existing = await Category.findOne({ name: doc.name });
        if (existing) { ids.set(doc.name, existing._id); report.skipped.Category = (report.skipped.Category || 0) + 1; continue; }
        // A few old category artwork references have no trusted local source.
        // Reuse a reviewed, already-planned image from that same category.
        const fallback = plan.records.Product.find(product => product.category === doc.name && product.imageKeys.length)?.imageKeys[0];
        doc.artwork = categoryPhotos.get(String(doc._id)) || mapped.get(assetKey) || mapped.get(fallback);
        if (!doc.artwork) throw new Error('Category has no reviewed Cloudinary artwork');
        ids.set(doc.name, doc._id);
      }
      if (kind === 'User') doc.profileImage = mapped.get(portraitKey);
      if (kind === 'Shop') {
        const state = states.find(s => s.name === doc.state), city = cities.find(c => String(c.stateId) === state.id && c.name === doc.city);
        doc.stateId = state._id; doc.cityId = city._id; doc.ownerPortraitUrl = mapped.get(portraitKey); doc.logoUrl = mapped.get(portraitKey); doc.bannerUrl = mapped.get(bannerKey);
      }
      if (kind === 'Product') { doc.images = productPhotos.get(String(doc._id)) || imageKeys.map(key => mapped.get(key)); doc.categoryId = ids.get(doc.category); }
      await new collections[kind](doc).validate(); documents.push(doc);
    }
    // Never overwrite edited or unrelated records at deterministic IDs.
    const existing = await collections[kind].find({ _id: { $in: documents.map(d => d._id) } }).select('seedKey source').lean();
    if (existing.some(e => !documents.some(d => String(d._id) === String(e._id) && d.seedKey === e.seedKey && d.source === e.source))) throw new Error('Migration ID collision; existing records preserved');
    const result = documents.length ? await collections[kind].bulkWrite(documents.map(doc => ({ updateOne: { filter: { _id: doc._id, seedKey: doc.seedKey }, update: { $setOnInsert: doc }, upsert: true } }))) : null;
    report.inserted[kind] = result?.upsertedCount || 0; report.skipped[kind] = (report.skipped[kind] || 0) + documents.length - (result?.upsertedCount || 0);
  }
  return report;
}

export async function recordDemoAsset(entry, result, actorId) {
  if (result.public_id !== entry.publicId || result.resource_type !== 'image' || !result.secure_url?.startsWith('https://')) throw new Error('Unexpected Cloudinary asset');
  return MediaAsset.findOneAndUpdate({ publicId: entry.publicId }, { $setOnInsert: { ...base('media', entry.key), ownerType: entry.ownerType, ownerId: entry.ownerId, ...(entry.ownerType === 'profile' ? { jewellerId: entry.ownerId } : {}), assetId: result.asset_id, publicId: result.public_id, secureUrl: result.secure_url, assetFolder: entry.folder, resourceType: 'image', format: result.format, width: result.width, height: result.height, bytes: result.bytes, version: result.version, altText: entry.ownerType === 'profile' ? 'Fictional illustrated demo owner' : 'Shared illustrative demo catalogue image', uploadedBy: actorId, hash: entry.sha256, status: 'active' } }, { upsert: true, runValidators: true, returnDocument: 'after' });
}
