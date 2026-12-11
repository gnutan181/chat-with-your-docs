/**
 * DEVELOPMENT-ONLY stand-in for the subset of the Supabase Auth (GoTrue) HTTP API that
 * supabase-js uses for email/password auth. It lets the whole product run and be tested
 * end-to-end offline. It issues HS256 tokens shaped exactly like Supabase's
 * (iss <url>/auth/v1, aud "authenticated", role "authenticated").
 * Never deploy this; production uses the real Supabase Auth.
 */
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import express from 'express';
import { SignJWT, jwtVerify } from 'jose';
import pg from 'pg';

const PORT = Number(process.env.AUTH_PORT ?? 54321);
const SECRET = new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET ?? '');
const ISSUER = `http://localhost:${PORT}/auth/v1`;
if (process.env.NODE_ENV === 'production' || SECRET.length < 32) {
  console.error('dev-auth: refusing to start (production, or SUPABASE_JWT_SECRET shorter than 32 chars)');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
await pool.query(`create table if not exists auth.dev_credentials (
  user_id uuid primary key references auth.users (id) on delete cascade,
  password_hash text not null)`);

type UserRow = { id: string; email: string; created_at: Date };
const refreshTokens = new Map<string, string>();

const hash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 32).toString('hex')}`;
};
const verifyPw = (pw: string, stored: string) => {
  const [salt, key] = stored.split(':');
  return timingSafeEqual(scryptSync(pw, Buffer.from(salt!, 'hex'), 32), Buffer.from(key!, 'hex'));
};
const userJson = (u: UserRow) => ({
  id: u.id,
  aud: 'authenticated',
  role: 'authenticated',
  email: u.email,
  email_confirmed_at: u.created_at.toISOString(),
  created_at: u.created_at.toISOString(),
  updated_at: u.created_at.toISOString(),
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  identities: [],
});
async function session(u: UserRow) {
  const expiresIn = 3600;
  const access_token = await new SignJWT({ email: u.email, role: 'authenticated', aal: 'aal1' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(u.id)
    .setIssuer(ISSUER)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime(`${expiresIn}s`)
    .sign(SECRET);
  const refresh_token = randomBytes(24).toString('hex');
  refreshTokens.set(refresh_token, u.id);
  return {
    access_token,
    token_type: 'bearer',
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    refresh_token,
    user: userJson(u),
  };
}
const fail = (res: express.Response, status: number, code: string, msg: string) =>
  res.status(status).json({ code: status, error_code: code, msg });

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

app.post('/auth/v1/signup', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email)) return fail(res, 400, 'validation_failed', 'Invalid email');
  if (typeof password !== 'string' || password.length < 8) return fail(res, 422, 'weak_password', 'Password should be at least 8 characters.');
  const exists = await pool.query('select 1 from auth.users where email = $1', [email.toLowerCase()]);
  if (exists.rowCount) return fail(res, 422, 'user_already_exists', 'User already registered');
  const id = randomUUID();
  const u = await pool.query<UserRow>('insert into auth.users (id, email) values ($1, $2) returning id, email, created_at', [id, email.toLowerCase()]);
  await pool.query('insert into auth.dev_credentials (user_id, password_hash) values ($1, $2)', [id, hash(password)]);
  res.json(await session(u.rows[0]!));
});

app.post('/auth/v1/token', async (req, res) => {
  const grant = req.query.grant_type;
  if (grant === 'password') {
    const { email, password } = req.body ?? {};
    const r = await pool.query<UserRow & { password_hash: string }>(
      `select u.id, u.email, u.created_at, c.password_hash from auth.users u join auth.dev_credentials c on c.user_id = u.id where u.email = $1`,
      [String(email ?? '').toLowerCase()],
    );
    if (!r.rows[0] || !verifyPw(String(password ?? ''), r.rows[0].password_hash)) {
      return fail(res, 400, 'invalid_credentials', 'Invalid login credentials');
    }
    return res.json(await session(r.rows[0]));
  }
  if (grant === 'refresh_token') {
    const userId = refreshTokens.get(req.body?.refresh_token);
    if (!userId) return fail(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token');
    refreshTokens.delete(req.body.refresh_token);
    const r = await pool.query<UserRow>('select id, email, created_at from auth.users where id = $1', [userId]);
    return res.json(await session(r.rows[0]!));
  }
  fail(res, 400, 'unsupported_grant_type', 'Unsupported grant type');
});

app.get('/auth/v1/user', async (req, res) => {
  try {
    const token = (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { payload } = await jwtVerify(token, SECRET, { issuer: ISSUER, audience: 'authenticated' });
    const r = await pool.query<UserRow>('select id, email, created_at from auth.users where id = $1', [payload.sub]);
    if (!r.rows[0]) return fail(res, 404, 'user_not_found', 'User not found');
    res.json(userJson(r.rows[0]));
  } catch {
    fail(res, 401, 'bad_jwt', 'invalid JWT');
  }
});

app.post('/auth/v1/logout', (_req, res) => res.status(204).end());

app.listen(PORT, () => console.log(`dev-auth (Supabase Auth stand-in) on http://localhost:${PORT}`));
