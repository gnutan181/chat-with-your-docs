import type { NextFunction, Request, Response } from 'express';
import { AuthError, type AuthUser, type TokenVerifier } from '../auth/jwt.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

export function requireAuth(verifier: TokenVerifier) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.header('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match?.[1]) {
      res.status(401).json({ error: { code: 'unauthenticated', message: 'Missing bearer token' } });
      return;
    }
    try {
      req.user = await verifier.verify(match[1]);
      next();
    } catch (err) {
      const message = err instanceof AuthError ? err.message : 'Invalid token';
      res.status(401).json({ error: { code: 'unauthenticated', message } });
    }
  };
}

/** For handlers mounted behind requireAuth. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new Error('requireAuth middleware not applied');
  return req.user;
}
