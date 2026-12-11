import { Router } from 'express';
import type { LocalStorage } from '../providers/storage.js';

/** Serves local-storage objects behind short-lived HMAC tokens (PROVIDERS=fake only). */
export function localFilesRouter(storage: LocalStorage, corsOrigin: string) {
  const r = Router();
  r.get('/files/:token', async (req, res) => {
    const p = storage.verifyToken(req.params.token);
    if (!p) {
      res.status(403).json({ error: { code: 'invalid_token', message: 'Link expired or invalid' } });
      return;
    }
    try {
      const bytes = await storage.get(p);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Access-Control-Allow-Origin': corsOrigin.split(',')[0]!.trim(),
      });
      res.send(bytes);
    } catch {
      res.status(404).json({ error: { code: 'not_found', message: 'File not found' } });
    }
  });
  return r;
}
