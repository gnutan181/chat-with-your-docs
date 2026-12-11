import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

export interface AuthUser {
  id: string;
  email: string | null;
}

export interface TokenVerifier {
  verify(token: string): Promise<AuthUser>;
}

export class AuthError extends Error {}

const Claims = z.object({
  sub: z.string().uuid(),
  role: z.literal('authenticated'),
  email: z.string().optional(),
});

export interface VerifierOptions {
  supabaseUrl: string;
  /** HS256 shared secret (legacy Supabase projects). */
  hsSecret?: string;
  /** Override key resolution for asymmetric tokens (tests); defaults to the project's JWKS. */
  jwks?: JWTVerifyGetKey;
}

/**
 * Verifies Supabase access tokens locally (no network round-trip per request).
 * Supports both legacy HS256 projects and asymmetric signing keys via JWKS.
 * Audience, issuer, expiry, subject and role are all enforced.
 */
export function createSupabaseVerifier(opts: VerifierOptions): TokenVerifier {
  const issuer = `${opts.supabaseUrl.replace(/\/$/, '')}/auth/v1`;
  const secret = opts.hsSecret ? new TextEncoder().encode(opts.hsSecret) : undefined;
  let jwks = opts.jwks;

  return {
    async verify(token: string): Promise<AuthUser> {
      let alg: string | undefined;
      try {
        alg = decodeProtectedHeader(token).alg;
      } catch {
        throw new AuthError('Malformed token');
      }
      try {
        let payload;
        if (alg === 'HS256') {
          if (!secret) throw new AuthError('HS256 tokens are not accepted');
          ({ payload } = await jwtVerify(token, secret, { issuer, audience: 'authenticated', algorithms: ['HS256'] }));
        } else {
          jwks ??= createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
          ({ payload } = await jwtVerify(token, jwks, {
            issuer,
            audience: 'authenticated',
            algorithms: ['ES256', 'RS256', 'EdDSA'],
          }));
        }
        const claims = Claims.safeParse(payload);
        if (!claims.success) throw new AuthError('Token is missing required claims');
        return { id: claims.data.sub, email: claims.data.email ?? null };
      } catch (err) {
        if (err instanceof AuthError) throw err;
        throw new AuthError('Invalid or expired token');
      }
    },
  };
}
