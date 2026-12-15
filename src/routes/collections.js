import express from 'express';
import { z } from 'zod';
import { Wishlist, Cart, Product, Shop, User } from '../models.js';
import { objectId, pageInput } from '../schemas.js';
import { ApiError } from '../middleware.js';

async function availableProduct(id) {
  const product = await Product.findOne({ _id: id, status: 'published', isDemo: { $ne: true }, archivedAt: { $exists: false } }).select('name images actualPrice offerAmount jewellerId category purity weight');
  if (!product || !await Shop.exists({ jewellerId: product.jewellerId, status: 'active', isDemo: { $ne: true } }) || !await User.exists({ _id: product.jewellerId, status: 'active', deletedAt: { $exists: false }, isDemo: { $ne: true } })) return null;
  return product;
}
export function collectionRoutes() {
  const router = express.Router();
  router.get('/wishlist', async (req, res) => {
    const { page, limit } = pageInput.parse(req.query), query = { customerId: req.user._id };
    const records = await Wishlist.find(query).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit);
    const data = await Promise.all(records.map(async item => ({ ...item.toJSON(), product: await availableProduct(item.productId) })));
    res.json({ data, pagination: { page, limit, total: await Wishlist.countDocuments(query) } });
  });
  const addWishlist = async (req, res) => {
    const productId = objectId.parse(req.params.productId || z.object({ productId: objectId }).strict().parse(req.body).productId);
    if (!await availableProduct(productId)) throw new ApiError(404, 'Product not found');
    const item = await Wishlist.findOneAndUpdate({ customerId: req.user._id, productId }, { $setOnInsert: { customerId: req.user._id, productId } }, { upsert: true, returnDocument: 'after', runValidators: true });
    res.status(201).json({ data: item });
  };
  router.post('/wishlist/:productId', addWishlist);
  router.post('/wishlist', addWishlist);
  router.delete('/wishlist/:productId', async (req, res) => {
    await Wishlist.deleteOne({ customerId: req.user._id, productId: objectId.parse(req.params.productId) }); res.status(204).end();
  });
  async function cartResponse(user) {
    const cart = await Cart.findOne({ customerId: user._id });
    return cart ? { ...cart.toJSON(), items: await Promise.all(cart.items.map(async item => ({ productId: String(item.productId), quantity: item.quantity, addedAt: item.addedAt, product: await availableProduct(item.productId) }))) } : { customerId: user.id, items: [], version: 0 };
  }
  router.get('/cart', async (req, res) => res.json({ data: await cartResponse(req.user) }));
  router.post('/cart/items', async (req, res) => {
    const { productId, quantity } = z.object({ productId: objectId, quantity: z.number().int().min(1).max(100).default(1) }).strict().parse(req.body);
    if (!await availableProduct(productId)) throw new ApiError(404, 'Product not found');
    try { await Cart.updateOne({ customerId: req.user._id }, { $setOnInsert: { items: [] } }, { upsert: true }); } catch (error) { if (error.code !== 11000) throw error; }
    const updated = await Cart.updateOne({ customerId: req.user._id, 'items.productId': productId }, { $set: { 'items.$.quantity': quantity }, $inc: { version: 1 } });
    if (!updated.matchedCount) {
      const added = await Cart.updateOne({ customerId: req.user._id, 'items.productId': { $ne: productId }, $expr: { $lt: [{ $size: '$items' }, 100] } }, { $push: { items: { productId, quantity, addedAt: new Date() } }, $inc: { version: 1 } }, { runValidators: true });
      if (!added.modifiedCount && !await Cart.exists({ customerId: req.user._id, 'items.productId': productId })) throw new ApiError(409, 'Enquiry collection is full');
    }
    res.status(201).json({ data: await cartResponse(req.user) });
  });
  router.patch('/cart/items/:productId', async (req, res) => {
    const { quantity } = z.object({ quantity: z.number().int().min(1).max(100) }).strict().parse(req.body);
    const changed = await Cart.updateOne({ customerId: req.user._id, 'items.productId': objectId.parse(req.params.productId) }, { $set: { 'items.$.quantity': quantity }, $inc: { version: 1 } }, { runValidators: true });
    if (!changed.matchedCount) throw new ApiError(404, 'Enquiry item not found');
    res.json({ data: await cartResponse(req.user) });
  });
  router.delete('/cart/items/:productId', async (req, res) => {
    await Cart.updateOne({ customerId: req.user._id }, { $pull: { items: { productId: objectId.parse(req.params.productId) } }, $inc: { version: 1 } }); res.status(204).end();
  });
  router.delete('/cart', async (req, res) => { await Cart.updateOne({ customerId: req.user._id }, { $set: { items: [] }, $inc: { version: 1 } }); res.status(204).end(); });
  return router;
}
