// Configuração central: caminhos do projeto e variáveis de ambiente.
import path from 'node:path';

export const ROOT_DIR = path.resolve(import.meta.dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

/** Raiz dos uploads (servida em /uploads). Configurável por UPLOADS_DIR; padrão public/uploads. */
export function getUploadsDir() {
  return path.resolve(ROOT_DIR, process.env.UPLOADS_DIR || path.join('public', 'uploads'));
}

// Valores padrão resolvidos ao carregar o módulo (o servidor aceita outro diretório em createAppServer).
export const UPLOADS_DIR = getUploadsDir();
export const PRODUCT_UPLOADS_DIR = path.join(UPLOADS_DIR, 'products');

export function getDbPath() {
  const custom = process.env.DB_PATH;
  if (custom === ':memory:') return custom;
  return path.resolve(ROOT_DIR, custom || path.join('data', 'jampaleds.db'));
}

export function getPort() {
  const port = Number.parseInt(process.env.PORT ?? '', 10);
  return Number.isInteger(port) && port >= 0 && port < 65536 ? port : 3000;
}

export function isSecureCookie() {
  return isProduction() || process.env.COOKIE_SECURE === '1';
}

/** Número de proxies reversos confiáveis à frente do servidor (TRUST_PROXY=N; 0 = nenhum). */
export function trustedProxyHops() {
  const hops = Number.parseInt(process.env.TRUST_PROXY ?? '', 10);
  return Number.isInteger(hops) && hops > 0 ? Math.min(hops, 10) : 0;
}

/**
 * Endereço público do site, sem barra no fim (ex.: https://jampaleds.com.br), usado nos links de pedido
 * e na prévia do WhatsApp. Vem de PUBLIC_URL; sem ele, do Host da requisição (http, ou https atrás
 * de proxy confiável que informe X-Forwarded-Proto).
 */
export function getPublicUrl(req) {
  const configured = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^\s/]+$/i.test(configured)) return configured;
  const host = String(req?.headers?.host || '').toLowerCase();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$|^\[[0-9a-f:]+\](:\d{1,5})?$/.test(host)) return '';
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',').pop().trim().toLowerCase();
  const proto = trustedProxyHops() && forwardedProto === 'https' ? 'https' : isProduction() ? 'https' : 'http';
  return `${proto}://${host}`;
}

export function isProduction() {
  return process.env.NODE_ENV === 'production';
}

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const JSON_BODY_LIMIT = 100 * 1024;
export const IMAGE_BODY_LIMIT = 6 * 1024 * 1024;
export const REVIEW_BODY_LIMIT = 14 * 1024 * 1024;
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
