import mongoose from 'mongoose';
import { createApp } from './src/app.js';
import { readConfig } from './src/config.js';

// Vercel reuses this module and its connection pool across warm requests.
const config = readConfig();
const app = createApp(config);
// Only the Vercel entry point runs behind its managed proxy.
app.set('trust proxy', 1);
await mongoose.connect(config.mongoUri, {
  serverSelectionTimeoutMS: 10000,
  maxPoolSize: 5,
  maxIdleTimeMS: 60000,
  autoIndex: false,
  autoCreate: false,
});

export default app;
