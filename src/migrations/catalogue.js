import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';

const fixtureUrl = new URL('../../fixtures/catalogue-v1.json', import.meta.url);
export const slugify = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const stableId = key => new mongoose.Types.ObjectId(createHash('sha256').update(`sonasathi:v1:${key}`).digest('hex').slice(0, 24));
const unionTerritories = new Set(['Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry']);
export async function loadFixture() {
  const bytes = await readFile(fixtureUrl);
  return { fixture: JSON.parse(bytes), sourceHash: createHash('sha256').update(bytes).digest('hex') };
}
export function buildCatalogue(fixture) {
  const records = { State: [], City: [], Category: [], User: [], Shop: [], Product: [], VisitingHours: [], Visit: [] };
  const quarantined = [];
  function base(source, type, legacyId) {
    const key = `${source}:${type}:${legacyId}`;
    return { _id: stableId(key), source, legacyId: String(legacyId), seedKey: key, isDemo: true, migratedAt: new Date(fixture.capturedAt) };
  }
  for (const region of fixture.storefront.regions) {
    const state = { ...base('locations', 'state', slugify(region.name)), name: region.name, code: slugify(region.name), kind: unionTerritories.has(region.name) ? 'unionTerritory' : 'state', active: true, isDemo: false };
    records.State.push(state);
    for (const city of region.cities) records.City.push({ ...base('locations', 'city', `${state.code}/${slugify(city.name)}`), stateId: state._id, name: city.name, slug: slugify(city.name), location: { type: 'Point', coordinates: [city.lng, city.lat] }, approximate: true, active: true, isDemo: false });
  }
  for (const [index, category] of fixture.storefront.categories.entries()) records.Category.push({ ...base('catalogue', 'category', category.slug), name: category.name, slug: category.slug, aliases: category.slug === 'nath' ? ['Nose', 'Nath'] : [], description: category.description, artwork: category.image, sortOrder: index, active: true });
  const categoryFor = name => records.Category.find(c => c.name === name || c.aliases.includes(name));
  const addShop = (source, legacyId, info, ownerName, email, hours) => {
    const user = { ...base(source, 'user', legacyId), name: ownerName || info.name, email: email || `${slugify(legacyId)}@catalogue.example.invalid`, role: 'jeweller', status: 'inactive', provisioningStatus: 'pending', emailVerified: false };
    records.User.push(user);
    const state = records.State.find(s => s.name === info.state);
    const city = records.City.find(c => c.name === info.city && String(c.stateId) === String(state?._id));
    const shop = { ...base(source, 'shop', legacyId), jewellerId: user._id, shopName: info.name, slug: info.slug, ownerName: user.name, address: info.address, city: info.city, state: info.state,
      stateId: state?._id, cityId: city?._id, description: info.description, phone: info.phone, area: info.area, specialty: info.specialty,
      status: 'inactive', bannerUrl: info.banner, coordinateAccuracy: 'approximate',
      ...(Number.isFinite(info.lng) && Number.isFinite(info.lat) ? { location: { type: 'Point', coordinates: [info.lng, info.lat] } } : {}) };
    records.Shop.push(shop);
    if (hours) records.VisitingHours.push({ ...base(source, 'hours', legacyId), jewellerId: user._id, shopId: shop._id, week: hours.week, timezone: 'Asia/Kolkata' });
    return { user, shop };
  };
  const owners = new Map();
  for (const shop of fixture.storefront.shops) owners.set(`storefront:${shop.slug}`, addShop('storefront', shop.slug, { ...shop, banner: fixture.storefront.banners[shop.slug] }));
  for (const owner of fixture.admin.jewellers) owners.set(`admin:${owner.id}`, addShop('admin', owner.id, { ...owner.shop, name: owner.shop.shopName, slug: slugify(`demo-${owner.shop.shopName}`) }, owner.name, `${owner.id}@admin.example.invalid`, fixture.admin.visitingHours.find(h => h.jewellerId === owner.id)));
  for (const product of fixture.storefront.products) {
    const owner = owners.get(`storefront:${product.storeSlug}`), category = categoryFor(product.category);
    if (!owner || !category) throw new Error('Source product has an invalid shop/category relationship');
    records.Product.push({ ...base('storefront', 'product', product.id), jewellerId: owner.user._id, shopId: owner.shop._id, categoryId: category._id,
      name: product.name, slug: `demo-${slugify(product.name)}-${product.id}`, category: category.name, actualPrice: product.price, weight: Number(product.weight), purity: product.purity,
      metal: product.metal, stoneCharges: product.stoneCharges, images: [product.image, product.alternateImage].filter(Boolean), status: 'draft', pricingMode: 'manual', availability: 'available' });
  }
  for (const product of fixture.admin.products) {
    const owner = owners.get(`admin:${product.jewellerId}`), category = categoryFor(product.category);
    if (!owner || !category) throw new Error('Admin fixture product has an invalid owner/category');
    const { id, jewellerId, createdAt, ...data } = product;
    records.Product.push({ ...data, ...base('admin', 'product', id), category: category.name, categoryId: category._id, jewellerId: owner.user._id, shopId: owner.shop._id, slug: `demo-admin-${id}`, status: 'draft' });
  }
  // Visits are preserved in the source snapshot. Inconsistent owners and identities
  // cannot be promoted into operational booking records or real customer accounts.
  for (const visit of fixture.admin.visits) {
    const product = fixture.admin.products.find(p => p.id === visit.productId);
    quarantined.push({ source: 'admin', legacyId: visit.id, entity: 'visit', reason: product?.jewellerId !== visit.jewellerId ? 'Product/jeweller ownership mismatch' : 'Fictional visit has no verified customer identity; retain fixture only' });
  }
  return { records, quarantined };
}
