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

export function isProduction() {
  return process.env.NODE_ENV === 'production';
}

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const JSON_BODY_LIMIT = 100 * 1024;
export const IMAGE_BODY_LIMIT = 6 * 1024 * 1024;
export const REVIEW_BODY_LIMIT = 14 * 1024 * 1024;
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
