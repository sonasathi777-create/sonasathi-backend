// Explicit one-account linking/bootstrap. No password, bulk provisioning or email.
import mongoose from 'mongoose';
import { createClerkClient } from '@clerk/express';
import { User, AuditLog, WebhookEvent } from '../src/models.js';
import { connectSeed } from '../src/migrations/runner.js';

try {
  if (!process.env.CLERK_SECRET_KEY || !process.env.LINK_CLERK_USER_ID) throw new Error('Clerk secret and explicit subject required');
  // Deliberately reuse the guarded non-production target: never load backend/.env.
  await connectSeed(process.env);
  const client = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  const identity = await client.users.getUser(process.env.LINK_CLERK_USER_ID);
  const primary = identity.emailAddresses.find(e => e.id === identity.primaryEmailAddressId);
  if (primary?.verification?.status !== 'verified') throw new Error('Verified primary email required');
  if (await WebhookEvent.exists({ provider: 'clerk', entityId: identity.id, eventType: 'user.deleted' })) throw new Error('Deleted identity cannot be linked');
  if (process.argv.includes('--bootstrap-admin')) {
    if (!process.env.BOOTSTRAP_ADMIN_EMAIL || primary.emailAddress.toLowerCase() !== process.env.BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) throw new Error('Bootstrap identity email mismatch');
    if (await User.exists({ role: 'admin' }) || await User.exists({ email: primary.emailAddress.toLowerCase() })) throw new Error('Existing account requires explicit linking, not bootstrap');
    const user = await User.create({ name: [identity.firstName, identity.lastName].filter(Boolean).join(' ') || 'Platform Admin', email: primary.emailAddress.toLowerCase(), clerkUserId: identity.id, role: 'admin', status: 'active', emailVerified: true });
    await AuditLog.create({ actorId: user._id, action: 'identity.bootstrap-admin', targetType: 'User', targetId: user._id });
  } else {
    if (!mongoose.isObjectIdOrHexString(process.env.LINK_MONGO_USER_ID)) throw new Error('Explicit MongoDB user ID required');
    const user = await User.findById(process.env.LINK_MONGO_USER_ID);
    if (!user || user.isDemo || user.deletedAt || user.clerkUserId || user.email !== primary.emailAddress.toLowerCase()) throw new Error('Account is not eligible or verified email does not match');
    const linked = await User.updateOne({ _id: user._id, clerkUserId: { $exists: false } }, { $set: { clerkUserId: identity.id, emailVerified: true } }, { runValidators: true });
    if (!linked.modifiedCount) throw new Error('Account changed concurrently');
    await AuditLog.create({ actorId: user._id, action: 'identity.link', targetType: 'User', targetId: user._id });
  }
  console.log('Identity linked. MongoDB account ID, role and legacy credentials were preserved.');
} catch (error) {
  console.error(JSON.stringify({ error: 'Identity linking failed; verify explicit non-production target, identity and account eligibility', type: error.name }));
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
