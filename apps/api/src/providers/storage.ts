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
