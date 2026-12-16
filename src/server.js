import mongoose from 'mongoose';
import { readConfig } from './config.js';
import { createApp } from './create-app.js';
// Pause Clerk for npm run dev. npm run dev:clerk keeps the configured provider.
// readConfig still rejects legacy authentication in production.
const config = readConfig(process.argv.includes('--legacy-auth')
  ? { ...process.env, AUTH_PROVIDER: 'legacy' }
  : process.env);
try {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000, autoIndex: !config.production });
  const server = createApp(config).listen(config.port, () => console.log(`Sonasathi API listening on port ${config.port}`));
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    server.close(async () => { await mongoose.disconnect(); clearTimeout(timeout); process.exit(0); });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
} catch (error) {
  console.error(`API startup failed (${error.name}). Check MongoDB connectivity and configuration.`);
  await mongoose.disconnect();
  process.exitCode = 1;
}
