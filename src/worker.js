import mongoose from 'mongoose';
import { readConfig } from './config.js';
import { createMetalsProvider } from './providers/metals.js';
import { createGoldRateService } from './services/gold-rates.js';
import { runGoldSchedule } from './workers/gold-scheduler.js';
import { createResendProvider } from './providers/resend.js';
import { createNotificationWorker, enqueueReminders } from './services/notifications.js';
import { createCloudinaryProvider } from './providers/cloudinary.js';
import { reconcileMedia } from './workers/media-cleanup.js';
import { User } from './models.js';
import { createProvisioningService } from './services/provisioning.js';
import { createClerkProvisioner } from './providers/clerk.js';
import { createClerkClient } from '@clerk/express';

let stopped = false;
process.on('SIGTERM', () => { stopped = true; });
process.on('SIGINT', () => { stopped = true; });
try {
  const config = readConfig();
  await mongoose.connect(config.mongoUri, { autoIndex: !config.production, serverSelectionTimeoutMS: 10000 });
  const rates = createGoldRateService(createMetalsProvider(process.env.METALS_DEV_API_KEY, process.env.METALS_DEV_REFERENCE_PURITY));
  const notifications = createNotificationWorker(createResendProvider(), { emailEnabled: process.env.EMAIL_ENABLED === 'true', production: config.production, testAllowlist: (process.env.EMAIL_TEST_ALLOWLIST || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean), frontendUrl: process.env.FRONTEND_URL, adminUrl: process.env.ADMIN_URL });
  const media = createCloudinaryProvider(config.cloudinary);
  const provision = config.authProvider === 'clerk' ? createProvisioningService({ media, identity: createClerkProvisioner(createClerkClient({ secretKey: config.clerk.secretKey })), rootFolder: config.rootFolder }) : null;
  do {
    if (process.env.GOLD_RATE_SCHEDULER_ENABLED === 'true') await runGoldSchedule(rates);
    if (process.env.NOTIFICATION_WORKER_ENABLED === 'true') {
      await enqueueReminders();
      for (let i = 0; i < 20; i++) { if (!await notifications.processOne()) break; }
    }
    if (process.env.MEDIA_CLEANUP_WORKER_ENABLED === 'true') await reconcileMedia(media);
    if (provision && process.env.PROVISIONING_WORKER_ENABLED === 'true') {
      const pending = await User.find({ role: 'jeweller', isDemo: { $ne: true }, provisioningStatus: { $in: ['pending', 'failed'] } }).limit(10);
      for (const user of pending) { try { await provision(user.id); } catch { /* Failures remain pending for retry. */ } }
    }
    if (process.argv.includes('--once') || stopped) break;
    await new Promise(resolve => setTimeout(resolve, 15000));
  } while (!stopped);
} catch (error) { console.error({ error: 'Worker failed', type: error.name }); process.exitCode = 1; }
finally { await mongoose.disconnect(); }
