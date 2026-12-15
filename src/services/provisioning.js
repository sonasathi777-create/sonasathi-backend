import { User, AuditLog, NotificationOutbox } from '../models.js';
import { ApiError } from '../middleware.js';
import { randomUUID } from 'node:crypto';

export function createProvisioningService({ media, identity, rootFolder = 'sonasathi' }) {
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(rootFolder)) throw new Error('Invalid Cloudinary root folder');
  return async function provision(userId, actorId) {
    let user = await User.findById(userId);
    if (!user || user.role !== 'jeweller' || user.isDemo) throw new ApiError(404, 'Jeweller not eligible for provisioning');
    if (!['pending', 'failed'].includes(user.provisioningStatus)) return user;
    const lease = randomUUID();
    user = await User.findOneAndUpdate({ _id: userId, provisioningStatus: { $in: ['pending', 'failed'] }, $or: [{ provisioningLeaseUntil: { $exists: false } }, { provisioningLeaseUntil: { $lte: new Date() } }] },
      { $set: { provisioningLeaseUntil: new Date(Date.now() + 300000), provisioningLeaseToken: lease } }, { returnDocument: 'after' });
    if (!user) throw new ApiError(409, 'Jeweller provisioning already in progress');
    // MongoDB immutable ID is the folder and identity idempotency key.
    const folder = `${rootFolder}/jewellers/${user.id}`;
    if (user.cloudinaryFolder && user.cloudinaryFolder !== folder) throw new ApiError(409, 'Provisioning folder differs from configured root');
    user.cloudinaryFolder = folder;
    user.status = 'inactive';
    user.provisioningStatus = 'pending';
    await user.save();
    try {
      await media.ensureFolder(folder);
      const account = user.clerkUserId ? { id: user.clerkUserId } : await identity.ensureUser({ id: user.id, email: user.email, name: user.name });
      if (!account?.id) throw new Error('Missing provider identity');
      user.clerkUserId = account.id;
      user.provisioningStatus = 'ready';
      user.status = 'active';
      user.provisioningError = undefined;
      user.provisioningSteps = { folder: 'ready', identity: 'ready' };
      const completed = await User.updateOne({ _id: user._id, provisioningLeaseToken: lease }, { $set: { clerkUserId: user.clerkUserId, provisioningStatus: 'ready', status: 'active', provisioningSteps: { folder: 'ready', identity: 'ready' } }, $unset: { provisioningError: 1 } }, { runValidators: true });
      if (!completed.modifiedCount) throw new Error('Provisioning lease no longer owned');
      await NotificationOutbox.updateOne({ dedupeKey: `onboarding:${user.id}:v1` }, { $setOnInsert: { eventType: 'jeweller.onboarded', recipientId: user._id, aggregateId: user._id, templateVersion: 'v1', payload: { name: user.name } } }, { upsert: true, runValidators: true });
      await AuditLog.create({ actorId, action: 'jeweller.provisioned', targetType: 'User', targetId: user._id });
      return user;
    } catch {
      // Retry can look up the same provider external ID after a partial DB failure.
      await User.updateOne({ _id: user._id, provisioningLeaseToken: lease }, { $set: { provisioningStatus: 'failed', status: 'inactive', provisioningError: 'Provider provisioning incomplete; retry required' } });
      throw new ApiError(502, 'Jeweller provisioning incomplete; account saved for retry');
    } finally {
      await User.updateOne({ _id: userId, provisioningLeaseToken: lease }, { $unset: { provisioningLeaseUntil: 1, provisioningLeaseToken: 1 } });
    }
  };
}
