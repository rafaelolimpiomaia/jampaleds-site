// Senhas (scrypt), sessões (token guardado como sha256), cookie e CSRF.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { SESSION_TTL_MS, isSecureCookie } from './config.js';
import { nowIso } from './db.js';
import { HttpError, assertSameOrigin, parseCookies } from './http-utils.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const SESSION_COOKIE = 'jl_session';
export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,64}$/;
const MAX_PASSWORD_LENGTH = 256;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const { N, r, p, keylen } = SCRYPT;
  const hash = await scrypt(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (![N, r, p].every(Number.isInteger) || !expected.length) return false;
  const actual = await scrypt(password, salt, expected.length, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, expected);
}

// Hash fictício para gastar o mesmo tempo quando o usuário não existe. É calculado ao carregar
// o módulo, para que o primeiro login com usuário inexistente não demore mais que os outros.
const dummyHash = hashPassword(crypto.randomBytes(16).toString('hex'));
function getDummyHash() {
  return dummyHash;
}

export function generatePassword() {
  return crypto.randomBytes(18).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqualStrings(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Confere usuário e senha. Devolve o admin ou null. */
export async function authenticate(db, username, password) {
  const admin = db.prepare('SELECT id, username, password_hash FROM admins WHERE username = ?').get(username);
  if (!admin) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }
  return (await verifyPassword(password, admin.password_hash)) ? admin : null;
}

export function createSession(db, adminId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  db.prepare('INSERT INTO sessions (id_hash, admin_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), adminId, csrfToken, expiresAt, now.toISOString());
  db.prepare('UPDATE admins SET last_login_at = ? WHERE id = ?').run(now.toISOString(), adminId);
  return { token, csrfToken };
}

export function sessionCookie(token) {
  const attrs = [`${SESSION_COOKIE}=${token}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${SESSION_TTL_MS / 1000}`];
  if (isSecureCookie()) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearSessionCookie() {
  const attrs = [`${SESSION_COOKIE}=`, 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=0'];
  if (isSecureCookie()) attrs.push('Secure');
  return attrs.join('; ');
}

/** Sessão válida da requisição, ou null. */
export function getSession(db, req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token || token.length > 200) return null;
  const row = db.prepare(
    `SELECT s.id_hash, s.csrf_token, s.expires_at, a.id AS admin_id, a.username
       FROM sessions s JOIN admins a ON a.id = s.admin_id
      WHERE s.id_hash = ?`,
  ).get(sha256(token));
  if (!row) return null;
  if (row.expires_at <= nowIso()) {
    db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(row.id_hash);
    return null;
  }
  return { idHash: row.id_hash, csrfToken: row.csrf_token, user: { id: row.admin_id, username: row.username } };
}

export function requireSession(db, req) {
  const session = getSession(db, req);
  if (!session) throw new HttpError('UNAUTHORIZED', 'Faça login para continuar.');
  return session;
}

/** Exige X-CSRF-Token igual ao da sessão e Origin (se houver) igual ao host. */
export function requireCsrf(req, session) {
  assertSameOrigin(req);
  const header = req.headers['x-csrf-token'];
  if (typeof header !== 'string' || !safeEqualStrings(header, session.csrfToken)) {
    throw new HttpError('FORBIDDEN', 'Token CSRF ausente ou inválido. Recarregue a página e tente novamente.');
  }
}

export function deleteSession(db, idHash) {
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
}

export function purgeExpiredSessions(db) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
}

/** Limpa sessões expiradas periodicamente; devolve a função que para a limpeza. */
export function startSessionCleanup(db, intervalMs = 60 * 60 * 1000) {
  const timer = setInterval(() => {
    try {
      if (db.isOpen) purgeExpiredSessions(db);
    } catch (err) {
      console.error(`Falha ao limpar sessões expiradas: ${err.message}`);
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function validateNewPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= MAX_PASSWORD_LENGTH;
}

/** Cria o admin ou redefine a senha (encerrando as sessões dele). */
export async function upsertAdmin(db, username, password) {
  const hash = await hashPassword(password);
  const existing = db.prepare('SELECT id FROM admins WHERE username = ?').get(username);
  if (existing) {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hash, existing.id);
    db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(existing.id);
    return { id: existing.id, created: false };
  }
  const info = db.prepare('INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run(username, hash, nowIso());
  return { id: Number(info.lastInsertRowid), created: true };
}

/** Se não houver admin, cria um a partir de ADMIN_USERNAME/ADMIN_PASSWORD. */
export async function ensureAdminFromEnv(db, env = process.env) {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM admins').get();
  if (count > 0) return false;
  const username = env.ADMIN_USERNAME;
  const password = env.ADMIN_PASSWORD;
  if (!username || !password) return false;
  if (!USERNAME_RE.test(username)) throw new Error('ADMIN_USERNAME inválido: use de 3 a 64 letras, números, ponto, hífen ou sublinhado.');
  if (!validateNewPassword(password)) throw new Error('ADMIN_PASSWORD inválida: use de 8 a 256 caracteres.');
  await upsertAdmin(db, username, password);
  return true;
}

export const MAX_LOGIN_PASSWORD_LENGTH = MAX_PASSWORD_LENGTH;
