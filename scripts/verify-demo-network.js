// Read-only post-import verification. Never creates indexes or modifies records.
import mongoose from 'mongoose';
import { writeFile } from 'node:fs/promises';
import { v2 as cloudinary } from 'cloudinary';
import { buildDemoNetwork, networkSource } from '../src/migrations/demo-network.js';
import { readCloudinaryConfig } from '../src/cloudinary-config.js';
import { User, Shop, Product, Category, MediaAsset, NotificationOutbox } from '../src/models.js';

try {
  const cloud = readCloudinaryConfig(), plan = await buildDemoNetwork(cloud.CLOUDINARY_ROOT_FOLDER || 'sonasathi');
  await mongoose.connect(process.env.VERIFY_MONGODB_URI || process.env.MONGODB_URI, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
  const [users, shops, products, media, categories, indexes] = await Promise.all([
    User.find({ source: networkSource }).select('+passwordHash').lean(), Shop.find({ source: networkSource }).lean(), Product.find({ source: networkSource }).lean(),
    MediaAsset.find({ source: networkSource }).lean(), Category.find().lean(), Shop.collection.indexes(),
  ]);
  const userById = new Map(users.map(u => [String(u._id), u])), shopById = new Map(shops.map(s => [String(s._id), s])), categoryIds = new Set(categories.map(c => String(c._id)));
  const isCloud = url => typeof url === 'string' && url.startsWith(`https://res.cloudinary.com/${cloud.CLOUDINARY_CLOUD_NAME}/`);
  const coverage = new Map();
  for (const shop of shops) {
    const key = `${shop.state}/${shop.city}`;
    if (!coverage.has(key)) coverage.set(key, { owners: new Set(), shops: 0, products: 0 });
    coverage.get(key).owners.add(String(shop.jewellerId)); coverage.get(key).shops++;
  }
  for (const product of products) {
    const shop = shopById.get(String(product.shopId));
    if (shop) coverage.get(`${shop.state}/${shop.city}`).products++;
  }
  const notificationJobs = await NotificationOutbox.countDocuments({ recipientId: { $in: users.map(u => u._id) } });
  const checks = {
    expectedCounts: users.length === 156 && shops.length === 312 && products.length === 3120 && media.length === plan.plannedUploads,
    cityCoverage: coverage.size === 78 && [...coverage.values()].every(c => c.owners.size === 2 && c.shops === 4 && c.products === 40),
    twoShopsPerOwner: users.every(u => shops.filter(s => String(s.jewellerId) === String(u._id)).length === 2),
    tenProductsPerShop: shops.every(s => products.filter(p => String(p.shopId) === String(s._id)).length === 10),
    validProductReferences: products.every(p => shopById.has(String(p.shopId)) && String(shopById.get(String(p.shopId)).jewellerId) === String(p.jewellerId) && categoryIds.has(String(p.categoryId))),
    allRecordsMarkedDemo: [...users, ...shops, ...products, ...media].every(r => r.isDemo === true),
    noDemoCredentialsOrProviderIdentities: users.every(u => !u.passwordHash && !u.clerkUserId && u.email.endsWith('@example.invalid')),
    noDemoEmailJobs: notificationJobs === 0,
    portraitOwnership: shops.every(s => s.portraitIsIllustration && s.ownerPortraitUrl === userById.get(String(s.jewellerId))?.profileImage),
    imagesStoredInCloudinary: categories.filter(c => c.source === networkSource).every(c => isCloud(c.artwork)) && users.every(u => isCloud(u.profileImage)) && shops.every(s => isCloud(s.logoUrl) && isCloud(s.bannerUrl) && isCloud(s.ownerPortraitUrl)) && products.every(p => p.images.length > 0 && p.images.every(isCloud)),
    exactManifestAssets: plan.entries.every(e => media.some(m => m.publicId === e.publicId && m.hash === e.sha256 && m.status === 'active')),
    noUniqueShopOwnerConstraint: !indexes.some(i => i.unique && Object.keys(i.key).length === 1 && i.key.jewellerId === 1),
    shopSlugStillUnique: indexes.some(i => i.unique && i.key.slug === 1),
    demoAddressesLabelled: shops.every(s => /fictional/i.test(s.address) && s.coordinateAccuracy === 'approximate'),
  };
  const credentials = { cloud_name: cloud.CLOUDINARY_CLOUD_NAME, api_key: cloud.CLOUDINARY_API_KEY, api_secret: cloud.CLOUDINARY_API_SECRET };
  const found = new Map();
  let cursor;
  for (let page = 0; page < 3; page++) {
    const result = await cloudinary.api.resources({ ...credentials, resource_type: 'image', type: 'upload', prefix: cloud.CLOUDINARY_ROOT_FOLDER || 'sonasathi', max_results: 500, ...(cursor ? { next_cursor: cursor } : {}), timeout: 15000 });
    for (const asset of result.resources) found.set(asset.public_id, asset);
    if (plan.entries.every(e => found.has(e.publicId)) || !result.next_cursor) break;
    cursor = result.next_cursor;
  }
  checks.providerAssetVerification = media.every(m => found.get(m.publicId)?.asset_id === m.assetId);
  const api = {};
  for (const path of ['ready','products?limit=1','shops?limit=1']) {
    const response = await fetch(`http://localhost:4000/api/v1/${path}`, { signal: AbortSignal.timeout(20000) });
    const body = await response.json();
    api[path] = { status: response.status, ...(path === 'ready' ? { ready: body.data?.ready, demoDataVisible: body.data?.demoDataVisible } : { total: body.pagination?.total }) };
  }
  checks.publicCatalogueVisible = api.ready.status === 200 && api.ready.demoDataVisible === true && api['products?limit=1'].total >= 3120 && api['shops?limit=1'].total >= 312;
  const report = { verifiedAt: new Date().toISOString(), database: mongoose.connection.name, manifestHash: plan.manifestHash, counts: { jewellers: users.length, shops: shops.length, products: products.length, media: media.length, cities: coverage.size }, checks, api, status: Object.values(checks).every(Boolean) ? 'passed' : 'failed', sampleStorePath: shops[0] ? `/shop/${shops[0].slug}` : null };
  await writeFile('../docs/demo-network-verification.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'passed') process.exitCode = 1;
} catch (error) { console.error(JSON.stringify({ error: 'Read-only demo verification failed', type: error.name, providerStatus: error.http_code || error.error?.http_code || null })); process.exitCode = 1; }
finally { await mongoose.disconnect(); }
