import mongoose from 'mongoose';
import { writeFile } from 'node:fs/promises';
import { Product, Category, MediaAsset, User, AuditLog } from '../src/models.js';
import { jewelleryPhotographs, planJewelleryPhotoRepair } from '../src/migrations/jewellery-photos.js';

try {
  if (process.env.NODE_ENV === 'production') throw new Error('Development demo repair only');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
  if (mongoose.connection.name !== 'test') throw new Error('Target differs from the approved development database');
  const [products, categories, assets, photos] = await Promise.all([
    Product.find({ source: 'demo-network-v1', isDemo: true }).select('category images sourceProductRef source isDemo').lean(),
    Category.find({ source: 'demo-network-v1', isDemo: true }).lean(),
    MediaAsset.find({ source: 'demo-network-v1', ownerType: 'platform' }).select('hash format secureUrl status').lean(), jewelleryPhotographs(),
  ]);
  const plan = planJewelleryPhotoRepair(products, categories, assets, photos);
  const report = { database: mongoose.connection.name, productChanges: plan.productChanges.length, categoryChanges: plan.categoryChanges.length, availablePhotoDesigns: plan.availablePhotoDesigns, categoryCoverage: plan.categoryCoverage, uploadsRequired: 0, mode: process.argv.includes('--apply') ? 'apply' : 'dry-run' };
  const reportPath = `../docs/jewellery-photo-repair-${report.mode}${report.mode === 'apply' ? `-${Date.now()}` : ''}.json`;
  await writeFile(reportPath, JSON.stringify({ ...report, changes: plan }, null, 2) + '\n', report.mode === 'apply' ? { flag: 'wx' } : {});
  if (report.mode === 'apply') {
    const actor = await User.findOne({ role: 'admin', status: 'active', isDemo: { $ne: true } });
    if (!actor) throw new Error('Active administrator required');
    const productResult = plan.productChanges.length ? await Product.bulkWrite(plan.productChanges.map(change => ({ updateOne: { filter: { _id: change.id, source: 'demo-network-v1', isDemo: true, images: { $eq: change.before } }, update: { $set: { images: change.after } } } }))) : null;
    const categoryResult = plan.categoryChanges.length ? await Category.bulkWrite(plan.categoryChanges.map(change => ({ updateOne: { filter: { _id: change.id, source: 'demo-network-v1', isDemo: true, artwork: change.before }, update: { $set: { artwork: change.after } } } }))) : null;
    report.productsUpdated = productResult?.modifiedCount || 0; report.categoriesUpdated = categoryResult?.modifiedCount || 0;
    await AuditLog.create({ actorId: actor._id, action: 'migration.demo-jewellery-photos', targetType: 'Product', changes: report });
    if (report.productsUpdated !== report.productChanges || report.categoriesUpdated !== report.categoryChanges) throw new Error('Some records changed concurrently; operator changes preserved, rerun review');
    await writeFile(reportPath, JSON.stringify({ ...report, status: 'applied', changes: plan }, null, 2) + '\n');
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) { console.error(JSON.stringify({ error: 'Photo repair stopped; check target and existing photo coverage', type: error.name })); process.exitCode = 1; }
finally { await mongoose.disconnect(); }
