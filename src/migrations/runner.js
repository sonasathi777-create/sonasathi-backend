import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import * as models from '../models.js';
import { loadFixture, buildCatalogue } from './catalogue.js';

const groups = { locations: ['State', 'City'], categories: ['Category'], jewellers: ['User'], shops: ['Shop'], products: ['Product'], hours: ['VisitingHours'], all: ['State', 'City', 'Category', 'User', 'Shop', 'Product', 'VisitingHours'] };
export function validateSeedTarget(env) {
  if (env.NODE_ENV === 'production' || !['development', 'staging', 'test'].includes(env.SEED_ENVIRONMENT)) throw new Error('Seed writes require an explicit non-production SEED_ENVIRONMENT');
  const uri = env.SEED_MONGODB_URI;
  if (!uri || !/^mongodb(?:\+srv)?:\/\//.test(uri)) throw new Error('SEED_MONGODB_URI is required; application MONGODB_URI is never used');
  const name = uri.split('?')[0].slice(uri.split('?')[0].lastIndexOf('/') + 1);
  if (!/^[a-zA-Z0-9_-]+$/.test(name) || !name.endsWith(`_${env.SEED_ENVIRONMENT}`) || name !== env.SEED_DATABASE_NAME) throw new Error('Seed database name must exactly match SEED_DATABASE_NAME and end with _<SEED_ENVIRONMENT>');
  return uri;
}
export async function catalogueReport() {
  const { fixture, sourceHash } = await loadFixture();
  const { records, quarantined } = buildCatalogue(fixture);
  const failures = [];
  for (const [name, docs] of Object.entries(records)) {
    const keys = new Set();
    for (const doc of docs) {
      if (keys.has(doc.seedKey)) failures.push({ entity: name, key: doc.seedKey, reason: 'Duplicate migration key' });
      keys.add(doc.seedKey);
      try { await new models[name](doc).validate(); }
      catch (error) { failures.push({ entity: name, key: doc.seedKey, reason: error.message }); }
    }
  }
  const knownImages = new Set(fixture.assets.map(a => a.path));
  const imageRefs = [...new Set([...fixture.storefront.products.flatMap(p => [p.image, p.alternateImage]), ...fixture.storefront.categories.map(c => c.image), ...Object.values(fixture.storefront.banners)].filter(Boolean))];
  const missingImages = imageRefs.filter(i => i.startsWith('/') && !knownImages.has(i));
  const report = { migrationKey: 'catalogue-v1', version: 1, sourceHash, status: failures.length || missingImages.length ? 'failed' : quarantined.length ? 'needs-review' : 'succeeded',
    source: { storefrontProducts: fixture.storefront.products.length, storefrontShops: fixture.storefront.shops.length, adminProducts: fixture.admin.products.length, adminShops: fixture.admin.jewellers.length, sourceCategoryLabels: fixture.storefront.categories.length + fixture.admin.categories.length, regions: fixture.storefront.regions.length, cities: records.City.length, uniqueImageReferences: imageRefs.length, availableLocalAssets: fixture.assets.length },
    planned: Object.fromEntries(Object.entries(records).map(([name, docs]) => [name, docs.length])), inserted: {}, skipped: {}, failed: failures, quarantined, missingImages, duplicateDetection: failures.filter(f => f.reason.startsWith('Duplicate')), externalOperations: 0 };
  return { report, records };
}
export async function applyCatalogue({ group = 'all', persistRun = true } = {}) {
  if (!groups[group]) throw new Error('Unknown seed group');
  const { records, report } = await catalogueReport();
  if (report.failed.length || report.missingImages.length) throw new Error('Fixture validation failed; inspect seed:dry-run');
  const run = persistRun && await models.MigrationRun.create({ migrationKey: report.migrationKey, runId: randomUUID(), sourceHash: report.sourceHash, version: 1, mode: 'apply' });
  try {
    for (const name of groups[group]) {
      const Model = models[name], docs = records[name];
      // Insert only. Never adopt or overwrite an unrelated ID, slug, name or email.
      for (const doc of docs) {
        const existing = await Model.findById(doc._id).lean();
        if (existing) {
          if (existing.seedKey !== doc.seedKey || existing.source !== doc.source || existing.isDemo !== doc.isDemo) throw new Error(`Migration identity collision in ${name}; no existing record was overwritten`);
          report.skipped[name] = (report.skipped[name] || 0) + 1;
          continue;
        }
        // Verify references before each insert, including individual seed commands.
        for (const [field, target] of Object.entries({ stateId: 'State', cityId: 'City', jewellerId: 'User', shopId: 'Shop', categoryId: 'Category' })) {
          if (doc[field] && !(await models[target].exists({ _id: doc[field] }))) throw new Error(`${name} dependency ${target} is missing; seed dependencies first`);
        }
        await Model.create(doc);
        report.inserted[name] = (report.inserted[name] || 0) + 1;
      }
    }
    if (run) { run.status = report.status; run.endedAt = new Date(); run.report = report; await run.save(); }
    return report;
  } catch (error) {
    if (run) { run.status = 'failed'; run.endedAt = new Date(); run.report = { ...report, failure: 'Insert failed; existing records preserved. Review namespace/unique constraints and dependency order.' }; await run.save(); }
    throw error;
  }
}
export async function verifyCatalogue() {
  const { report, records } = await catalogueReport();
  report.migrated = {}; report.missingRecords = []; report.invalidRelationships = []; report.mode = 'verify';
  for (const [name, docs] of Object.entries(records)) {
    let count = 0;
    for (const doc of docs) {
      const stored = await models[name].findOne({ _id: doc._id, seedKey: doc.seedKey }).lean();
      if (!stored) { report.missingRecords.push({ entity: name, key: doc.seedKey }); continue; }
      count++;
      for (const [field, target] of Object.entries({ stateId: 'State', cityId: 'City', jewellerId: 'User', shopId: 'Shop', categoryId: 'Category' })) {
        if (stored[field] && !(await models[target].exists({ _id: stored[field] }))) report.invalidRelationships.push({ entity: name, key: doc.seedKey, field });
      }
      if (stored.jewellerId && stored.shopId) {
        const shop = await models.Shop.findById(stored.shopId).lean();
        if (shop && String(shop.jewellerId) !== String(stored.jewellerId)) report.invalidRelationships.push({ entity: name, key: doc.seedKey, field: 'shop ownership' });
      }
    }
    report.migrated[name] = count;
  }
  report.status = report.missingRecords.length || report.invalidRelationships.length ? 'failed' : report.status;
  return report;
}
export async function ensureSeedIndexes() {
  // Add indexes only. Never use syncIndexes(), which can drop existing indexes.
  for (const name of [...groups.all, 'MigrationRun']) await models[name].createIndexes();
}
export async function connectSeed(env) {
  const uri = validateSeedTarget(env);
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
}
