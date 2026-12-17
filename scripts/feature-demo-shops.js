import mongoose from 'mongoose';
import { featureDemoShops } from '../src/migrations/featured-shops.js';

try {
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  const apply = process.argv.includes('--apply');
  const plan = await featureDemoShops();
  console.log(plan);
  if (apply && plan.planned) {
    if (plan.locations !== 78 || plan.shops !== 312) throw new Error('Unexpected network size');
    const result = await featureDemoShops(true);
    console.log(result);
    if (result.verified?.complete !== plan.locations) throw new Error('Verification failed');
  }
} catch (error) {
  console.error('Featured shop check failed', error.name, error.code ?? '');
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
