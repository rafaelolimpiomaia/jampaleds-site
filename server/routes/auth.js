// Login, sessão atual e logout do painel.
import {
  MAX_LOGIN_PASSWORD_LENGTH, authenticate, clearSessionCookie, createSession, deleteSession,
  getSession, requireCsrf, requireSession, sessionCookie,
} from '../auth.js';
import { HttpError, assertSameOrigin, getClientIp, readJson, sendJson, sendNoContent } from '../http-utils.js';
import { SlidingWindowLimiter } from '../rate-limit.js';

// 5 falhas a cada 15 min por IP + usuário; a 6ª tentativa recebe 429.
export const loginLimiter = new SlidingWindowLimiter({ windowMs: 15 * 60_000, max: 5 });
// Teto adicional só por IP (vários usuários tentados do mesmo endereço).
export const loginIpLimiter = new SlidingWindowLimiter({ windowMs: 15 * 60_000, max: 30 });

const INVALID_LOGIN = 'Usuário ou senha inválidos.';

export function registerAuthRoutes(router) {
  router.add('POST', '/api/auth/login', async (req, res, { db }) => {
    assertSameOrigin(req);
    const body = await readJson(req);
    const { username, password } = body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      throw new HttpError('VALIDATION', 'Informe usuário e senha.', {
        fields: {
          ...(typeof username === 'string' && username ? {} : { username: 'Informe o usuário.' }),
          ...(typeof password === 'string' && password ? {} : { password: 'Informe a senha.' }),
        },
      });
    }
    const ip = getClientIp(req);
    const key = `${ip}|${username.trim().toLowerCase()}`;
    // A tentativa é registrada antes de conferir a senha, para que requisições
    // simultâneas não escapem do limite; no sucesso o registro é desfeito.
    const limitedBy = loginIpLimiter.hit(ip) ? loginIpLimiter : loginLimiter.hit(key) ? loginLimiter : null;
    if (limitedBy) {
      if (limitedBy === loginLimiter) loginIpLimiter.release(ip);
      const retryKey = limitedBy === loginLimiter ? key : ip;
      throw new HttpError('RATE_LIMITED', 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.', {
        headers: { 'Retry-After': String(limitedBy.retryAfter(retryKey)) },
      });
    }
    const admin = username.length <= 64 && password.length <= MAX_LOGIN_PASSWORD_LENGTH
      ? await authenticate(db, username.trim(), password)
      : null;
    if (!admin) throw new HttpError('UNAUTHORIZED', INVALID_LOGIN);
    loginLimiter.reset(key);
    loginIpLimiter.release(ip);
    // Descarta a sessão anterior trazida no cookie, se houver.
    const previous = getSession(db, req);
    if (previous) deleteSession(db, previous.idHash);
    const { token, csrfToken } = createSession(db, admin.id);
    res.setHeader('Set-Cookie', sessionCookie(token));
    sendJson(res, 200, { user: { id: admin.id, username: admin.username }, csrfToken });
  });

  router.add('GET', '/api/auth/me', (req, res, { db }) => {
    const session = requireSession(db, req);
    sendJson(res, 200, { user: session.user, csrfToken: session.csrfToken });
  });

  router.add('POST', '/api/auth/logout', (req, res, { db }) => {
    req.resume();
    const session = getSession(db, req);
    if (session) {
      requireCsrf(req, session);
      deleteSession(db, session.idHash);
    } else {
      assertSameOrigin(req);
    }
    res.setHeader('Set-Cookie', clearSessionCookie());
    sendNoContent(res);
  });
}
