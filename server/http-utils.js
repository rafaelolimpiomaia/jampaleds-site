// Utilitários HTTP: erros padronizados, leitura de corpo com limite, cookies, cabeçalhos e roteador.
import { JSON_BODY_LIMIT, isProduction, trustedProxyHops } from './config.js';

const STATUS_BY_CODE = {
  VALIDATION: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA: 415,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export class HttpError extends Error {
  constructor(code, message, { fields, status, headers } = {}) {
    super(message);
    this.code = code;
    this.status = status ?? STATUS_BY_CODE[code] ?? 500;
    this.fields = fields;
    this.headers = headers;
  }
}

export const CSP =
  "default-src 'self'; img-src 'self' data:; " +
  "style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "script-src 'self'; connect-src 'self'; " +
  "base-uri 'self'; form-action 'self' https://wa.me; frame-ancestors 'none'";

export function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', CSP);
  if (isProduction()) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

export function sendNoContent(res) {
  res.statusCode = 204;
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export function sendError(res, err) {
  const error = { code: err.code, message: err.message };
  if (err.code === 'VALIDATION' && err.fields) error.fields = err.fields;
  if (err.headers) for (const [k, v] of Object.entries(err.headers)) res.setHeader(k, v);
  sendJson(res, err.status, { error });
}

/**
 * Lê o corpo inteiro respeitando o limite; acima dele lança 413 e para de acumular
 * (o restante é tratado por discardBody no servidor).
 */
export function readBody(req, limit = JSON_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new HttpError('PAYLOAD_TOO_LARGE', 'O corpo da requisição é grande demais.');
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(tooLarge());
      return;
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        failed = true;
        chunks.length = 0;
        req.off('data', onData);
        req.pause();
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!failed) {
        failed = true;
        reject(err);
      }
    });
  });
}

/**
 * Descarta o corpo não lido de uma requisição que já vai receber erro. Drena até `maxBytes`
 * para que o cliente consiga ler a resposta (evita ECONNRESET). Acima disso, continua
 * descartando por mais `graceMs` depois que a resposta for enviada e então destrói o socket.
 */
export function discardBody(req, res, { maxBytes = 1024 * 1024, graceMs = 2000 } = {}) {
  let drained = 0;
  const closeSoon = () => {
    setTimeout(() => {
      if (!req.complete) req.socket.destroy();
    }, graceMs).unref();
  };
  const onData = (chunk) => {
    drained += chunk.length;
    if (drained > maxBytes) {
      req.off('data', onData);
      if (res.writableFinished) closeSoon();
      else res.once('finish', closeSoon);
    }
  };
  req.on('data', onData);
  req.resume();
}

/**
 * Lê e interpreta um corpo JSON (objeto). `allowText` aceita também text/plain
 * (o navigator.sendBeacon envia strings assim).
 */
export async function readJson(req, { limit = JSON_BODY_LIMIT, allowText = false } = {}) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const accepted = type === 'application/json' || (allowText && type === 'text/plain');
  if (!accepted) {
    throw new HttpError('UNSUPPORTED_MEDIA', 'Envie os dados em JSON (Content-Type: application/json).');
  }
  const raw = await readBody(req, limit);
  let data;
  try {
    data = JSON.parse(raw.toString('utf8') || 'null');
  } catch {
    throw new HttpError('VALIDATION', 'JSON inválido.');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError('VALIDATION', 'O corpo da requisição deve ser um objeto JSON.');
  }
  return data;
}

/**
 * IP do cliente. Com TRUST_PROXY=N, usa o N-ésimo item a partir do fim do X-Forwarded-For
 * (os itens do início podem ser forjados pelo cliente).
 */
export function getClientIp(req) {
  const hops = trustedProxyHops();
  if (hops) {
    const chain = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    const forwarded = chain[Math.max(0, chain.length - hops)];
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || 'desconhecido';
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || name in out) continue;
    let value = part.slice(idx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

/** Recusa a requisição se o Origin, quando presente, não for o próprio host. */
export function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let host = null;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    host = null;
  }
  const expected = String(req.headers.host || '').toLowerCase();
  if (!host || !expected || host !== expected) {
    throw new HttpError('FORBIDDEN', 'Origem da requisição não permitida.');
  }
}

/** Converte um parâmetro de rota em id inteiro positivo, só na forma canônica (sem zero à esquerda); senão, 404. */
export function parseId(value, message = 'Registro não encontrado.') {
  if (!/^[1-9]\d{0,14}$/.test(value)) throw new HttpError('NOT_FOUND', message);
  return Number(value);
}

/** Roteador mínimo: padrões como '/api/admin/products/:id'. */
export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const parts = pattern.split('/').filter(Boolean);
    this.routes.push({ method, parts, handler });
    return this;
  }

  match(method, pathname) {
    const segments = pathname.split('/').filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const params = matchParts(route.parts, segments);
      if (params) return { handler: route.handler, params };
    }
    return null;
  }

  /** Métodos aceitos no caminho (para o 405 com Allow); GET implica HEAD. Vazio se o caminho não existe. */
  allowedMethods(pathname) {
    const segments = pathname.split('/').filter(Boolean);
    const methods = new Set();
    for (const route of this.routes) {
      if (!matchParts(route.parts, segments)) continue;
      methods.add(route.method);
      if (route.method === 'GET') methods.add('HEAD');
    }
    return [...methods];
  }
}

function matchParts(parts, segments) {
  if (parts.length !== segments.length) return null;
  const params = {};
  for (let i = 0; i < segments.length; i++) {
    const part = parts[i];
    if (part.startsWith(':')) params[part.slice(1)] = segments[i];
    else if (part !== segments[i]) return null;
  }
  return params;
}
