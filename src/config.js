import { readCloudinaryConfig } from './cloudinary-config.js';
export function readConfig(env = process.env) {
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  const origins = (env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!origins.length) throw new Error('ALLOWED_ORIGINS is required');
  for (const origin of origins) if (new URL(origin).origin !== origin) throw new Error('Use exact origins without paths');
  const production = env.NODE_ENV === 'production';
  const cloudinary = readCloudinaryConfig(env);
  const rootFolder = cloudinary.CLOUDINARY_ROOT_FOLDER || 'sonasathi';
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(rootFolder)) throw new Error('Invalid Cloudinary root folder');
  const authProvider = env.AUTH_PROVIDER || (production ? 'clerk' : 'legacy');
  if (!['clerk', 'legacy', 'admin-password'].includes(authProvider)) throw new Error('AUTH_PROVIDER must be clerk, admin-password or legacy');
  if (production && authProvider === 'legacy') throw new Error('Production requires Clerk or explicit admin-password authentication');
  if (authProvider === 'clerk' && (!env.CLERK_SECRET_KEY || !env.CLERK_PUBLISHABLE_KEY || !env.CLERK_WEBHOOK_SIGNING_SECRET)) throw new Error('Clerk mode requires publishable, secret and webhook signing keys');
  const authorizedParties = authProvider === 'clerk' ? (env.CLERK_AUTHORIZED_PARTIES || origins.join(',')).split(',').map(v => v.trim()).filter(Boolean) : [];
  for (const origin of authorizedParties) if (new URL(origin).origin !== origin || !origins.includes(origin)) throw new Error('Clerk authorized parties must be exact allowed application origins');
  if (production) for (const key of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) if (!env[key]) throw new Error(`${key} is required in production`);
  if (env.EMAIL_ENABLED === 'true') for (const key of ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'RESEND_WEBHOOK_SECRET', 'FRONTEND_URL', 'ADMIN_URL']) if (!env[key]) throw new Error(`${key} is required when email is enabled`);
  if (env.GOLD_RATE_SCHEDULER_ENABLED === 'true' && (!env.METALS_DEV_API_KEY || !['9K','10K','14K','18K','20K','22K','24K'].includes(env.METALS_DEV_REFERENCE_PURITY))) throw new Error('Gold scheduler requires a Metals.Dev key and explicit reference purity');
  return { mongoUri: env.MONGODB_URI, origins, production, rootFolder, cloudinary, port: Number(env.PORT || 4000), authProvider,
    clerk: { secretKey: env.CLERK_SECRET_KEY, publishableKey: env.CLERK_PUBLISHABLE_KEY, signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET, authorizedParties },
    demoDataVisible: env.DEMO_DATA_VISIBLE === 'true' };
}
