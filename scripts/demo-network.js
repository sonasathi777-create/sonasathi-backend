import mongoose from 'mongoose';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { createHash } from 'node:crypto';
import { buildDemoNetwork, allowMultipleShops, insertDemoNetwork, recordDemoAsset, networkSource, validateDemoLocations, validateDemoRecords, demoTarget } from '../src/migrations/demo-network.js';
import { connectSeed } from '../src/migrations/runner.js';
import { MediaAsset, User, AuditLog, Shop, Product } from '../src/models.js';
import { createCloudinaryProvider } from '../src/providers/cloudinary.js';

let temporary;
let stage = 'preflight';
try {
  // Only Cloudinary settings may be read from the user-maintained example.
  // Never adopt its database, authentication or mail configuration.
  const example = parseEnv(await readFile(new URL('../.env.example', import.meta.url), 'utf8'));
  const cloud = Object.fromEntries(['CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET','CLOUDINARY_ROOT_FOLDER','CLOUDINARY_FOLDER_MODE'].map(key => [key, process.env[key] || example[key]]));
  const cloudFingerprint = createHash('sha256').update(cloud.CLOUDINARY_CLOUD_NAME || '').digest('hex').slice(0,16);
  const plan = await buildDemoNetwork(cloud.CLOUDINARY_ROOT_FOLDER || 'sonasathi');
  await validateDemoRecords(plan);
  const summary = { cloudFingerprint, source: plan.source, manifestHash: plan.manifestHash, counts: plan.counts, cities: plan.cities, plannedUploads: plan.plannedUploads, uploadBytes: plan.uploadBytes, sharedDemoAssets: plan.sharedDemoAssets, portraits: plan.portraits, recordsPerCity: { jewellers: 2, stores: 4, products: 40 }, externalOperations: 0, requiresIndexChangeApproval: true, requiresTransferApproval: true };
  if (!process.argv.includes('--apply')) {
    if (process.env.DEMO_NETWORK_REPORT) await writeFile(process.env.DEMO_NETWORK_REPORT, JSON.stringify({ ...summary, cityCoverage: plan.cityCoverage, assets: plan.entries.map(({ svg, ...entry }) => entry) }, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(summary, null, 2));
  } else {
    if (process.env.APPROVED_DEMO_CLOUD !== cloudFingerprint || process.env.APPROVED_DEMO_NETWORK_HASH !== plan.manifestHash || process.env.ALLOW_SHOP_OWNER_INDEX_CHANGE !== 'true') throw new Error('Reviewed transfer manifest and exact shop-index-change approval are required');
    if (process.env.DEMO_DATABASE_NAME) {
      const target = demoTarget(process.env);
      await mongoose.connect(target.uri, { dbName: target.dbName, autoIndex: false, serverSelectionTimeoutMS: 10000 });
    } else await connectSeed(process.env);
    const actor = await User.findOne({ _id: process.env.MIGRATION_ACTOR_ID, role: 'admin', status: 'active', isDemo: { $ne: true } });
    if (!actor) throw new Error('Explicit authorized administrator required');
    await validateDemoLocations(plan);
    const sourceRoot = resolve('../frontend/public');
    // Validate all local source hashes and model fields before any upload or index change.
    for (const entry of plan.entries) if (entry.sourcePath) {
      const file = resolve(sourceRoot, entry.sourcePath.slice(1));
      if (!file.startsWith(sourceRoot + sep) || createHash('sha256').update(await readFile(file)).digest('hex') !== entry.sha256) throw new Error('Source differs from reviewed image');
    }
    const provider = createCloudinaryProvider(cloud), urls = new Map(), ensuredFolders = new Map();
    const limit = Number(process.env.DEMO_UPLOAD_BATCH_LIMIT || 25);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Batch limit must be 1-100');
    temporary = await mkdtemp(join(tmpdir(), 'sonasathi-demo-network-'));
    let uploaded = 0;
    const saved = await MediaAsset.find({ publicId: { $in: plan.entries.map(entry => entry.publicId) }, source: networkSource, status: 'active' }).lean();
    const savedById = new Map(saved.map(asset => [asset.publicId, asset]));
    const pending = [];
    for (const entry of plan.entries) {
      const asset = savedById.get(entry.publicId);
      if (asset?.hash === entry.sha256) urls.set(entry.key, asset.secureUrl);
      else if (pending.length < limit) pending.push(entry);
    }
    async function transfer(entry) {
      let result; stage = 'provider-lookup';
      try { result = await provider.inspect(entry.publicId); }
      catch (error) { if ((error.http_code || error.error?.http_code) !== 404) throw new Error('Provider reconciliation unavailable; no retry upload attempted'); }
      if (!result) {
        const file = entry.svg ? join(temporary, `${entry.key}.svg`) : resolve(sourceRoot, entry.sourcePath.slice(1));
        if (entry.svg) await writeFile(file, entry.svg, { flag: 'wx' });
        stage = 'provider-folder';
        if (!ensuredFolders.has(entry.folder)) ensuredFolders.set(entry.folder, provider.ensureFolder(entry.folder));
        await ensuredFolders.get(entry.folder);
        stage = 'provider-upload';
        result = await provider.upload(file, { folder: entry.folder, publicId: entry.publicId });
      }
      stage = 'asset-metadata';
      const asset = await recordDemoAsset(entry, result, actor._id);
      urls.set(entry.key, asset.secureUrl); uploaded++;
      if (uploaded % 5 === 0) console.log(JSON.stringify({ status: 'media-progress', batchReady: uploaded, readyImages: urls.size, totalImages: plan.entries.length }));
    }
    // Three bounded upload workers; settle all in-flight streams before temp cleanup.
    let next = 0, failure;
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
      while (!failure && next < pending.length) {
        const entry = pending[next++];
        try { await transfer(entry); } catch (error) { failure = error; }
      }
    }));
    if (failure) throw failure;
    if (urls.size !== plan.entries.length) {
      console.log(JSON.stringify({ status: 'partial media batch; rerun same reviewed hash to resume', uploadedOrReconciled: uploaded, readyImages: urls.size, remainingImages: plan.entries.length - urls.size, catalogueWrites: 0 }));
    } else {
      stage = 'shop-index';
      await allowMultipleShops({ approved: true });
      stage = 'catalogue-insert';
      const report = await insertDemoNetwork(plan, urls);
      await AuditLog.create({ actorId: actor._id, action: 'migration.demo-network', targetType: 'Shop', changes: { manifestHash: plan.manifestHash, report } });
      const stores = await Shop.countDocuments({ source: networkSource }), products = await Product.countDocuments({ source: networkSource });
      console.log(JSON.stringify({ status: 'completed', report, stores, products, externalIdentities: 0, emails: 0, note: 'Public demo visibility requires DEMO_DATA_VISIBLE=true in a non-production backend.' }));
    }
  }
} catch (error) { console.error(JSON.stringify({ error: 'Demo network operation stopped; review target, manifest, source hashes, batch and provider configuration', type: error.name, stage, providerStatus: error.http_code || error.error?.http_code || null, validationFields: Object.keys(error.errors || {}) })); process.exitCode = 1; }
finally {
  await mongoose.disconnect();
  if (temporary) {
    const target = resolve(temporary), root = resolve(tmpdir()) + sep;
    if (!target.startsWith(root) || !target.slice(root.length).startsWith('sonasathi-demo-network-')) throw new Error('Unsafe temporary path');
    await rm(target, { recursive: true, force: true });
  }
}
