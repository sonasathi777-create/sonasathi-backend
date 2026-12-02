export function readConfig(env = process.env) {
  if (!env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  const origins = (env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!origins.length) throw new Error('ALLOWED_ORIGINS is required');
  for (const origin of origins) if (new URL(origin).origin !== origin) throw new Error('Use exact origins without paths');
  return { mongoUri: env.MONGODB_URI, origins, production: env.NODE_ENV === 'production', port: Number(env.PORT || 4000) };
}
