import express from 'express';
import { z } from 'zod';
import { previewBrowserImport, applyBrowserImport } from '../migrations/browser.js';
import { AuditLog } from '../models.js';

export function browserMigrationRoutes() {
  const router = express.Router();
  router.post('/browser-preview', async (req, res) => res.json({ data: (await previewBrowserImport(req.user, req.body)).report }));
  router.post('/browser-apply', async (req, res) => {
    const hash = z.string().regex(/^[a-f0-9]{64}$/).parse(req.get('X-Approved-Preview'));
    const report = await applyBrowserImport(req.user, req.body, hash);
    await AuditLog.create({ actorId: req.user._id, action: 'migration.browser-import', targetType: 'User', targetId: report.targetJewellerId, changes: { inserted: report.inserted.length, skipped: report.skipped.length, sourceHash: report.sourceHash } });
    res.status(201).json({ data: report });
  });
  return router;
}
