import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchJson, ProviderError, type Storage } from './types.js';

const SAFE_PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/;

function assertSafePath(p: string) {
  if (!SAFE_PATH.test(p)) throw new Error(`Refusing unexpected storage path: ${p}`);
}

/** Supabase Storage over its REST API, authenticated with the service role key. */
export function supabaseStorage(opts: { url: string; serviceKey: string; bucket: string }): Storage {
  const base = `${opts.url.replace(/\/$/, '')}/storage/v1`;
  const headers = { Authorization: `Bearer ${opts.serviceKey}`, apikey: opts.serviceKey };

  return {
    async put(p, bytes, contentType) {
      assertSafePath(p);
      await fetchJson(
        `${base}/object/${opts.bucket}/${p}`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': contentType, 'x-upsert': 'false' },
          body: new Uint8Array(bytes),
        },
        'Supabase Storage',
      );
    },
    async get(p) {
      assertSafePath(p);
      let res: Response;
      try {
        res = await fetch(`${base}/object/authenticated/${opts.bucket}/${p}`, {
          headers,
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        throw new ProviderError(`Supabase Storage download failed: ${(err as Error).message}`, true);
      }
      if (!res.ok) {
        throw new ProviderError(`Supabase Storage download responded ${res.status}`, res.status >= 500);
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async remove(paths) {
      if (paths.length === 0) return;
      paths.forEach(assertSafePath);
      // Supabase returns 200 with the list of removed objects; missing ones are skipped.
      await fetchJson(
        `${base}/object/${opts.bucket}`,
        {
          method: 'DELETE',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes: paths }),
        },
        'Supabase Storage',
      );
    },
    async signedUrl(p, expiresIn) {
      assertSafePath(p);
      const body = (await fetchJson(
        `${base}/object/sign/${opts.bucket}/${p}`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ expiresIn }),
        },
        'Supabase Storage',
      )) as { signedURL?: string };
      if (!body?.signedURL) throw new ProviderError('Supabase Storage did not return a signed URL', true);
      return `${base}${body.signedURL}`;
    },
  };
}

/**
 * Local-filesystem storage for development and tests only. Signed URLs point at the API's
 * /files/:token route; tokens are HMAC-signed and expire like Supabase signed URLs.
 */
export interface LocalStorage extends Storage {
  verifyToken(token: string): string | null;
}

export function localStorage(opts: { dir: string; publicBaseUrl: string; secret?: string }): LocalStorage {
  const secret = opts.secret ?? randomBytes(32).toString('hex');
  const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url');
  const resolve = (p: string) => {
    assertSafePath(p);
    return path.join(opts.dir, p);
  };

  return {
    async put(p, bytes) {
      const file = resolve(p);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' });
    },
    async get(p) {
      try {
        return await readFile(resolve(p));
      } catch {
        throw new ProviderError(`Object not found: ${p}`, false);
      }
    },
    async remove(paths) {
      for (const p of paths) await rm(resolve(p), { force: true });
    },
    async signedUrl(p, expiresIn) {
      assertSafePath(p);
      const payload = Buffer.from(JSON.stringify({ p, exp: Date.now() + expiresIn * 1000 })).toString('base64url');
      return `${opts.publicBaseUrl.replace(/\/$/, '')}/files/${payload}.${sign(payload)}`;
    },
    verifyToken(token) {
      const [payload, sig] = token.split('.');
      if (!payload || !sig) return null;
      const expected = Buffer.from(sign(payload));
      const actual = Buffer.from(sig);
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
      try {
        const { p, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { p: string; exp: number };
        if (typeof exp !== 'number' || Date.now() > exp) return null;
        assertSafePath(p);
        return p;
      } catch {
        return null;
      }
    },
  };
}
