import { MediaAsset, Product, Shop, Category, User } from '../models.js';

export async function reconcileMedia(provider) {
  const assets = await MediaAsset.find({ $or: [{ status: { $in: ['failed', 'deleting'] } }, { status: 'pending', updatedAt: { $lt: new Date(Date.now() - 15 * 60000) } }] }).limit(25);
  for (const asset of assets) {
    try {
      if (!asset.publicId.startsWith(asset.assetFolder + '/')) continue;
      if (asset.operation === 'delete') {
        const linked = await Product.exists({ mediaAssetIds: asset._id }) || await Shop.exists({ $or: [{ logoAssetId: asset._id }, { coverAssetId: asset._id }, { gallery: asset._id }] }) || await Category.exists({ mediaAssetId: asset._id }) || await User.exists({ profileImage: asset.secureUrl });
        if (linked) continue;
        await provider.remove(asset.publicId); await asset.deleteOne(); continue;
      }
      const result = await provider.inspect(asset.publicId);
      if (result.public_id !== asset.publicId || result.resource_type !== 'image') continue;
      if (asset.ownerType === 'product') {
        const owner = await Product.findOne({ _id: asset.ownerId, jewellerId: asset.jewellerId });
        if (!owner) continue;
        await Product.updateOne({ _id: owner._id }, { $addToSet: { mediaAssetIds: asset._id, images: result.secure_url } });
      } else if (asset.ownerType === 'shop') {
        const owner = await Shop.findOne({ _id: asset.ownerId, jewellerId: asset.jewellerId });
        if (!owner) continue;
        if (asset.targetKind === 'shopLogo') await Shop.updateOne({ _id: owner._id }, { $set: { logoAssetId: asset._id, logoUrl: result.secure_url } });
        else if (asset.targetKind === 'shopCover') await Shop.updateOne({ _id: owner._id }, { $set: { coverAssetId: asset._id, bannerUrl: result.secure_url } });
        else await Shop.updateOne({ _id: owner._id }, { $addToSet: { gallery: asset._id } });
      } else if (asset.ownerType === 'category') await Category.updateOne({ _id: asset.ownerId }, { $set: { mediaAssetId: asset._id, artwork: result.secure_url } });
      else if (asset.ownerType === 'profile') await User.updateOne({ _id: asset.ownerId }, { $set: { profileImage: result.secure_url } });
      Object.assign(asset, { assetId: result.asset_id, secureUrl: result.secure_url, format: result.format, width: result.width, height: result.height, bytes: result.bytes, version: result.version, status: 'active', deletionError: undefined });
      await asset.save();
    } catch { /* Durable failed metadata remains for a later retry or manual reconciliation. */ }
  }
}
