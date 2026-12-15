import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { MediaAsset, Product, Category, Shop, User, PlatformSetting } from '../models.js';
import { loadFixture, buildCatalogue, stableId } from './catalogue.js';

export async function imageManifest(rootFolder = 'sonasathi') {
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(rootFolder)) throw new Error('Invalid immutable media root');
  const { fixture, sourceHash } = await loadFixture(), { records } = buildCatalogue(fixture);
  const files = new Map(fixture.assets.map(asset => [asset.path, asset])), entries = [];
  function add(entity, owner, url, index, kind) {
    if (!url) return;
    const local = url.startsWith('/'), asset = local ? files.get(url) : null;
    if (local && !asset) throw new Error('Missing trusted source image');
    if (!local && (new URL(url).protocol !== 'https:' || new URL(url).hostname !== 'images.unsplash.com')) throw new Error('Unapproved remote image origin');
    const hash = asset?.sha256 || createHash('sha256').update(url).digest('hex');
    const ownerType = entity === 'Product' ? 'product' : entity === 'Category' ? 'category' : 'shop';
    const folder = ownerType === 'category' ? `${rootFolder}/categories/${owner._id}` : `${rootFolder}/jewellers/${owner.jewellerId}/${ownerType === 'product' ? `products/${owner._id}` : 'shop/cover'}`;
    const seedKey = `images:v1:${entity}:${owner._id}:${hash}`;
    if (entries.some(e => e.seedKey === seedKey)) return;
    entries.push({ seedKey, entity, ownerType, ownerId: String(owner._id), jewellerId: owner.jewellerId ? String(owner.jewellerId) : undefined, sourceUrl: url, local, sha256: asset?.sha256, sourceHash: hash, bytes: asset?.bytes, publicId: `${folder}/${hash}`, assetFolder: folder, sortOrder: index, kind });
  }
  for (const product of records.Product) (product.images || []).forEach((url, index) => add('Product', product, url, index, 'product'));
  for (const category of records.Category) add('Category', category, category.artwork, 0, 'category');
  for (const shop of records.Shop) add('Shop', shop, shop.bannerUrl, 0, 'shopCover');
  const used = new Set(entries.filter(e => e.local).map(e => e.sourceUrl));
  for (const asset of fixture.assets) {
    if (used.has(asset.path)) continue;
    const ownerId = String(stableId(`platform-image:${asset.path}`)), seedKey = `images:v1:platform:${asset.sha256}`;
    entries.push({ seedKey, entity: 'PlatformSetting', ownerType: 'platform', ownerId, sourceUrl: asset.path, local: true, sha256: asset.sha256, sourceHash: asset.sha256, bytes: asset.bytes, publicId: `${rootFolder}/platform/${asset.sha256}`, assetFolder: `${rootFolder}/platform`, sortOrder: 0, kind: 'platform' });
  }
  const manifestHash = createHash('sha256').update(JSON.stringify({ sourceHash, entries })).digest('hex');
  return { version: 1, sourceHash, manifestHash, plannedUploads: entries.length, requiresPaidTransferApproval: true, entries };
}
export async function applyImageManifest(manifest, { provider, actorId, sourceRoot, limit = 25, materializeRemote }) {
  const actor = await User.findOne({ _id: actorId, role: 'admin', isDemo: { $ne: true }, status: 'active' });
  if (!actor) throw new Error('A real authorized migration administrator is required');
  const root = resolve(sourceRoot), report = { inserted: 0, skipped: 0, failed: [], remaining: 0 };
  for (const entry of manifest.entries) {
    if (report.inserted >= limit) { report.remaining++; continue; }
    try {
      const Model = { Product, Category, Shop, PlatformSetting }[entry.entity];
      if (entry.entity === 'PlatformSetting') await PlatformSetting.updateOne({ _id: entry.ownerId, key: `platform.asset.${entry.sourceHash}` }, { $setOnInsert: { value: { sourceUrl: entry.sourceUrl }, updatedBy: actor._id } }, { upsert: true });
      const owner = await Model.findOne(entry.entity === 'PlatformSetting' ? { _id: entry.ownerId, key: `platform.asset.${entry.sourceHash}` } : { _id: entry.ownerId, isDemo: true, seedKey: { $exists: true } });
      if (!owner || (entry.jewellerId && String(owner.jewellerId) !== entry.jewellerId)) throw new Error('Target is not the imported owner record');
      let media = await MediaAsset.findOne({ seedKey: entry.seedKey });
      if (!media) {
        let file;
        if (entry.local) {
          file = resolve(root, entry.sourceUrl.slice(1));
          if (!file.startsWith(root + sep)) throw new Error('Source image escapes trusted root');
          const bytes = await readFile(file);
          if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('Source file differs from reviewed fixture');
        } else {
          if (!materializeRemote) throw new Error('Remote image requires reviewed download and rights validation');
          file = await materializeRemote(entry.sourceUrl);
        }
        await provider.ensureFolder(entry.assetFolder);
        // Reconcile by deterministic public ID after interrupted previous runs.
        let result;
        try { result = await provider.inspect(entry.publicId); } catch { /* No provider asset from an earlier run. */ }
        if (!result) result = await provider.upload(file, { folder: entry.assetFolder, publicId: entry.publicId });
        if (result.public_id !== entry.publicId || result.resource_type !== 'image') throw new Error('Unexpected provider asset identity');
        media = await MediaAsset.create({ _id: stableId(entry.seedKey), seedKey: entry.seedKey, source: 'image-migration', legacyId: entry.seedKey, isDemo: true, migratedAt: new Date(), ownerType: entry.ownerType, ownerId: entry.ownerId, jewellerId: entry.jewellerId,
          productId: entry.ownerType === 'product' ? entry.ownerId : undefined, targetKind: entry.kind, assetId: result.asset_id, publicId: result.public_id, secureUrl: result.secure_url, assetFolder: entry.assetFolder, resourceType: 'image', format: result.format, width: result.width, height: result.height, bytes: result.bytes, version: result.version,
          sortOrder: entry.sortOrder, isPrimary: entry.sortOrder === 0, hash: entry.sourceHash, uploadedBy: actor._id, status: 'active' });
        report.inserted++;
      } else report.skipped++;
      if (entry.entity === 'Product') {
        await Product.updateOne({ _id: owner._id, isDemo: true }, { $addToSet: { mediaAssetIds: media._id } });
        // Replace only the original matching reference; preserve operator changes.
        const index = owner.images.indexOf(entry.sourceUrl);
        if (index >= 0) await Product.updateOne({ _id: owner._id, [`images.${index}`]: entry.sourceUrl }, { $set: { [`images.${index}`]: media.secureUrl } });
      } else if (entry.entity === 'Category') await Category.updateOne({ _id: owner._id, artwork: entry.sourceUrl }, { $set: { mediaAssetId: media._id, artwork: media.secureUrl } });
      else if (entry.entity === 'Shop') await Shop.updateOne({ _id: owner._id, bannerUrl: entry.sourceUrl }, { $set: { coverAssetId: media._id, bannerUrl: media.secureUrl } });
      else await PlatformSetting.updateOne({ _id: owner._id, 'value.sourceUrl': entry.sourceUrl }, { $set: { 'value.secureUrl': media.secureUrl, 'value.mediaAssetId': media._id } });
    } catch { report.failed.push({ key: entry.seedKey, reason: 'Transfer, source validation or attachment failed; existing records preserved' }); }
  }
  return report;
}
