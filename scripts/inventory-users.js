// Explicit non-production read-only inventory; no email/hash/token values in output.
import mongoose from 'mongoose';
import { User, Product, Shop, Visit, Session } from '../src/models.js';
import { connectSeed } from '../src/migrations/runner.js';
try {
  await connectSeed(process.env);
  const users = await User.find().select('_id role status clerkUserId isDemo').lean();
  const records = [];
  for (const user of users) records.push({ id: String(user._id), role: user.role, status: user.status, linked: Boolean(user.clerkUserId), isDemo: Boolean(user.isDemo),
    products: await Product.countDocuments({ jewellerId: user._id }), shops: await Shop.countDocuments({ jewellerId: user._id }),
    ownedVisits: await Visit.countDocuments({ jewellerId: user._id }), customerVisits: await Visit.countDocuments({ customerId: user._id }), sessions: await Session.countDocuments({ user: user._id }) });
  console.log(JSON.stringify({ readOnly: true, users: records }, null, 2));
} catch (error) { console.error(JSON.stringify({ error: 'Inventory failed; check explicit non-production target', type: error.name })); process.exitCode = 1; }
finally { await mongoose.disconnect(); }
