import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { MediaAsset, Product, Shop, Category, User, AuditLog, MediaLease } from '../models.js';
import { ApiError, assertOwner } from '../middleware.js';

export async function authorizeMediaTarget(user, kind, targetId, root = 'sonasathi') {
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(root)) throw new Error('Invalid media root');
  if (kind === 'category') {
    if (user.role !== 'admin') throw new ApiError(403, 'Administrator permission required');
    const target = await Category.findById(targetId);
    if (!target) throw new ApiError(404, 'Category not found');
    return { target, ownerType: 'category', ownerId: target._id, folder: `${root}/categories/${target.id}` };
  }
  let target, ownerType, ownerId, jewellerId, suffix;
  if (kind === 'product') {
    target = await Product.findById(targetId);
    if (!target) throw new ApiError(404, 'Product not found');
    ownerType = 'product'; ownerId = target._id; jewellerId = target.jewellerId; suffix = `products/${target.id}`;
  } else if (['shopLogo', 'shopCover', 'shopGallery'].includes(kind)) {
    target = await Shop.findById(targetId);
    if (!target) throw new ApiError(404, 'Shop not found');
    ownerType = 'shop'; ownerId = target._id; jewellerId = target.jewellerId; suffix = `shops/${target.id}/${{ shopLogo: 'logo', shopCover: 'cover', shopGallery: 'gallery' }[kind]}`;
  } else if (kind === 'profile') {
    target = await User.findById(targetId);
    if (!target || target.role !== 'jeweller') throw new ApiError(404, 'Jeweller not found');
    ownerType = 'profile'; ownerId = target._id; jewellerId = target._id; suffix = 'profile';
  } else throw new ApiError(400, 'Unknown upload target');
  assertOwner(user, jewellerId);
  return { target, kind, ownerType, ownerId, jewellerId, folder: `${root}/jewellers/${jewellerId}/${suffix}` };
}
const metadata = result => ({ assetId: result.asset_id, publicId: result.public_id, secureUrl: result.secure_url, resourceType: result.resource_type, format: result.format, width: result.width, height: result.height, bytes: result.bytes, version: result.version, status: 'active' });
export function createMediaService(provider) {
  return {
    async upload({ user, scope, files }) {
      const token = randomUUID(), key = `${scope.ownerType}:${scope.ownerId}`;
      try {
        await MediaLease.findOneAndUpdate({ key, $or: [{ until: { $lte: new Date() } }, { until: { $exists: false } }] }, { $set: { token, until: new Date(Date.now() + 600000) } }, { upsert: true });
      } catch (error) { if (error.code === 11000) throw new ApiError(409, 'Another image operation is in progress'); throw error; }
      try {
      const existing = await MediaAsset.countDocuments({ ownerType: scope.ownerType, ownerId: scope.ownerId });
      const output = [];
      const pending = [], hashes = new Set();
      for (const file of files) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(file.path)) hash.update(chunk);
        const digest = hash.digest('hex');
        if (hashes.has(digest)) continue;
        hashes.add(digest);
        const duplicate = await MediaAsset.findOne({ ownerType: scope.ownerType, ownerId: scope.ownerId, hash: digest });
        if (duplicate) {
          if (duplicate.status !== 'active') throw new ApiError(409, 'A previous upload of this image needs reconciliation before retry');
          if (scope.replacement && duplicate.id !== scope.replacement.id) throw new ApiError(409, 'This image already belongs to the resource');
          output.push(duplicate);
        } else pending.push({ file, digest });
      }
      if ((scope.replacement && files.length !== 1) || existing + pending.length - (scope.replacement ? 1 : 0) > 10) throw new ApiError(409, 'This resource supports at most ten images; replacements require one image');
      for (const [index, { file, digest }] of pending.entries()) {
        const primary = !existing || Boolean(scope.replacement?.isPrimary);
        const asset = new MediaAsset({ jewellerId: scope.jewellerId, ownerType: scope.ownerType, ownerId: scope.ownerId, targetKind: scope.kind,
          productId: scope.ownerType === 'product' ? scope.ownerId : undefined, assetId: 'pending', publicId: 'pending', secureUrl: '', assetFolder: scope.folder,
          format: file.format, width: file.width, height: file.height, bytes: file.size, version: 0, uploadedBy: user._id, sortOrder: scope.replacement?.sortOrder ?? existing + index, status: 'pending' });
        asset.publicId = `${scope.folder}/${asset.id}`;
        asset.assetId = `pending:${asset.id}`;
        asset.secureUrl = 'https://pending.invalid';
        asset.hash = digest;
        await asset.save();
        try {
          const result = await provider.upload(file.path, { folder: scope.folder, publicId: asset.publicId });
          Object.assign(asset, metadata(result));
          await asset.save();
          if (scope.ownerType === 'product') await Product.updateOne({ _id: scope.ownerId, jewellerId: scope.jewellerId }, { $addToSet: { mediaAssetIds: asset._id, images: asset.secureUrl } });
          else if (scope.ownerType === 'category') await Category.updateOne({ _id: scope.ownerId }, { $set: { mediaAssetId: asset._id, artwork: asset.secureUrl } });
          else if (scope.ownerType === 'shop') {
            if (scope.kind === 'shopLogo') await Shop.updateOne({ _id: scope.ownerId }, { $set: { logoAssetId: asset._id, logoUrl: asset.secureUrl } });
            else if (scope.kind === 'shopCover') await Shop.updateOne({ _id: scope.ownerId }, { $set: { coverAssetId: asset._id, bannerUrl: asset.secureUrl } });
            else await Shop.updateOne({ _id: scope.ownerId }, { $addToSet: { gallery: asset._id } });
          } else if (scope.ownerType === 'profile') await User.updateOne({ _id: scope.ownerId }, { $set: { profileImage: asset.secureUrl } });
          output.push(asset);
          if (scope.replacement) {
            const previous = scope.replacement;
            if (scope.ownerType === 'product') await Product.updateOne({ _id: scope.ownerId }, { $pull: { mediaAssetIds: previous._id, images: previous.secureUrl } });
            previous.status = 'deleting'; previous.operation = 'delete'; previous.isPrimary = false; await previous.save();
            try { await provider.remove(previous.publicId); await previous.deleteOne(); }
            catch { previous.status = 'failed'; previous.deletionError = 'Replacement succeeded; old asset deletion requires retry'; await previous.save(); }
          }
          if (primary) { asset.isPrimary = true; await asset.save(); }
        } catch {
          // Keep deterministic publicId + pending/failed record for reconciliation;
          // a retry must inspect the provider before issuing another upload.
          await MediaAsset.updateOne({ _id: asset._id }, { $set: { status: 'failed', deletionError: 'Upload or attachment incomplete; reconciliation required' } });
          throw new ApiError(502, 'Image upload incomplete; saved for reconciliation');
        }
      }
      await AuditLog.create({ actorId: user._id, action: 'media.uploaded', targetType: scope.ownerType, targetId: scope.ownerId });
      return output;
      } finally { await MediaLease.updateOne({ key, token }, { $set: { until: new Date() }, $unset: { token: 1 } }); }
    },
    async remove(user, asset) {
      if (asset.jewellerId) assertOwner(user, asset.jewellerId);
      else if (user.role !== 'admin') throw new ApiError(403, 'Administrator permission required');
      const attached = await Promise.all([
        Product.exists({ $or: [{ mediaAssetIds: asset._id }, { images: asset.secureUrl }] }), Shop.exists({ $or: [{ logoAssetId: asset._id }, { coverAssetId: asset._id }, { gallery: asset._id }, { logoUrl: asset.secureUrl }, { bannerUrl: asset.secureUrl }, { ownerPortraitUrl: asset.secureUrl }] }), Category.exists({ $or: [{ mediaAssetId: asset._id }, { artwork: asset.secureUrl }] }), User.exists({ profileImage: asset.secureUrl }),
      ]);
      if (attached.some(Boolean)) throw new ApiError(409, 'Detach or replace this image before deleting it');
      asset.status = 'deleting'; asset.operation = 'delete'; await asset.save();
      try { await provider.remove(asset.publicId); await asset.deleteOne(); }
      catch { asset.status = 'failed'; asset.deletionError = 'Provider deletion failed'; await asset.save(); throw new ApiError(502, 'Image deletion queued for retry'); }
    },
  };
}
