import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from 'jose';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSupabaseVerifier } from '../src/auth/jwt.js';
import { JWT_SECRET, SUPABASE_URL, signToken, testPool } from './helpers.js';

const pool = testPool();
afterAll(() => pool.end());

const app = createApp({
  pool,
  verifier: createSupabaseVerifier({ supabaseUrl: SUPABASE_URL, hsSecret: JWT_SECRET }),
  corsOrigin: 'http://localhost:3000',
  log: () => undefined,
});

describe('auth middleware', () => {
  it('health check is public', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok' });
  });

  it('rejects requests without a bearer token', async () => {
    const res = await request(app).get('/api/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });

  it('accepts a valid Supabase token and exposes the subject', async () => {
    const sub = randomUUID();
    const res = await request(app).get('/api/me').set('Authorization', `Bearer ${await signToken(sub)}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(sub);
  });

  it.each([
    ['expired', { expiresIn: '-1m' }],
    ['wrong secret', { secret: 'another-secret-that-is-long-enough-123' }],
    ['wrong issuer', { issuer: 'https://evil.example/auth/v1' }],
    ['wrong audience', { audience: 'anon' }],
    ['anon role', { role: 'anon' }],
  ])('rejects a token with %s', async (_label, opts) => {
    const token = await signToken(randomUUID(), opts);
    const res = await request(app).get('/api/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects a non-UUID subject', async () => {
    const res = await request(app).get('/api/me').set('Authorization', `Bearer ${await signToken('not-a-uuid')}`);
    expect(res.status).toBe(401);
  });

  it('rejects garbage tokens', async () => {
    const res = await request(app).get('/api/me').set('Authorization', 'Bearer abc.def');
    expect(res.status).toBe(401);
  });

  it('rejects alg=none tokens', async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated', iss: `${SUPABASE_URL}/auth/v1`, exp: Math.floor(Date.now() / 1000) + 600 })}.`;
    const res = await request(app).get('/api/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('verifies asymmetric (ES256) tokens against the JWKS', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256' };
    const verifier = createSupabaseVerifier({ supabaseUrl: SUPABASE_URL, jwks: createLocalJWKSet({ keys: [jwk] }) });
    const sub = randomUUID();
    const token = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setSubject(sub)
      .setIssuer(`${SUPABASE_URL}/auth/v1`)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(privateKey);
    await expect(verifier.verify(token)).resolves.toMatchObject({ id: sub });
    // An HS256 token is refused by a verifier configured without an HS secret.
    await expect(verifier.verify(await signToken(sub))).rejects.toThrow();
  });
});
