import { User, WebhookEvent } from '../models.js';
import { ApiError } from '../middleware.js';

function profileFields(profile) {
  // Webhooks use snake_case; the official Backend SDK returns camelCase resources.
  const addresses = profile.email_addresses || profile.emailAddresses;
  const primary = addresses?.find(e => e.id === (profile.primary_email_address_id || profile.primaryEmailAddressId));
  const email = primary?.email_address || primary?.emailAddress;
  if (!email) throw new ApiError(409, 'An email identity is required before this account can be linked');
  const firstName = profile.first_name || profile.firstName || '', lastName = profile.last_name || profile.lastName || '';
  const phone = (profile.phone_numbers || profile.phoneNumbers)?.find(p => p.id === (profile.primary_phone_number_id || profile.primaryPhoneNumberId));
  return { firstName, lastName, name: [firstName, lastName].filter(Boolean).join(' ') || email,
    displayName: [firstName, lastName].filter(Boolean).join(' ') || email,
    email: email.toLowerCase(), emailVerified: primary.verification?.status === 'verified',
    profileImage: profile.image_url || profile.imageUrl || '', phone: phone?.phone_number || phone?.phoneNumber || '' };
}
export async function synchronizeIdentity(profile, { at = new Date(profile.updated_at || profile.updatedAt || Date.now()), deleted = false } = {}) {
  const clerkUserId = profile.id;
  if (typeof clerkUserId !== 'string' || !clerkUserId.startsWith('user_')) throw new ApiError(400, 'Invalid identity subject');
  if (deleted) {
    await User.updateOne({ clerkUserId }, { $set: { status: 'inactive', deletedAt: at, identityUpdatedAt: at } });
    return null;
  }
  // A verified deletion is terminal, even if it arrived before the create event.
  if (await WebhookEvent.exists({ provider: 'clerk', entityId: clerkUserId, eventType: 'user.deleted' })) return null;
  const fields = profileFields(profile);
  let user = await User.findOne({ clerkUserId });
  if (user?.deletedAt) return null;
  if (!user) {
    if (await User.exists({ email: fields.email })) throw new ApiError(409, 'This email requires explicit account linking; contact the platform administrator');
    try {
      user = await User.create({ ...fields, clerkUserId, role: 'customer', status: 'active', identityUpdatedAt: at });
    } catch (error) {
      if (error.code !== 11000) throw error;
      user = await User.findOne({ clerkUserId });
      if (!user) throw new ApiError(409, 'This email requires explicit account linking');
    }
  }
  if (!user.identityUpdatedAt || user.identityUpdatedAt <= at) {
    // Never update role/status from provider metadata, including private metadata.
    await User.updateOne({ _id: user._id, deletedAt: { $exists: false }, $or: [{ identityUpdatedAt: { $lte: at } }, { identityUpdatedAt: { $exists: false } }] }, { $set: { ...fields, identityUpdatedAt: at } }, { runValidators: true });
  }
  return User.findById(user._id);
}
export function createIdentityResolver(getIdentity) {
  return async subject => {
    if (await WebhookEvent.exists({ provider: 'clerk', entityId: subject, eventType: 'user.deleted' })) throw new ApiError(403, 'Account is unavailable');
    let user = await User.findOne({ clerkUserId: subject });
    if (!user) {
      let identity;
      try { identity = await getIdentity(subject); }
      catch (error) { throw new ApiError(error.status === 404 ? 403 : 503, error.status === 404 ? 'Identity is unavailable' : 'Identity service is unavailable'); }
      user = await synchronizeIdentity(identity);
    }
    if (!user || user.status !== 'active' || user.deletedAt || user.isDemo) throw new ApiError(403, 'Account is inactive or unavailable');
    await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
    return user;
  };
}
