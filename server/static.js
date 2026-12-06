// Arquivos estáticos de public/, com proteção contra path traversal e cache por tipo.
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR, getUploadsDir } from './config.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

function sendText(res, status, text, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(text);
}

const notFound = (res) => sendText(res, 404, 'Página não encontrada.');

// Uploads têm nome único (cache imutável), menos as fotos de avaliação (cache curto: podem ser
// excluídas pelo painel); assets, cache longo; HTML, CSS e JS sempre revalidam.
function cacheControl(urlPath) {
  if (urlPath.startsWith('/uploads/reviews/')) return 'public, max-age=300';
  if (urlPath.startsWith('/uploads/')) return 'public, max-age=31536000, immutable';
  if (urlPath.startsWith('/assets/')) return 'public, max-age=2592000';
  return 'no-cache';
}

/**
 * Converte o caminho da URL num arquivo dentro de public/ (ou do diretório de uploads,
 * para /uploads/*), ou null.
 */
function resolvePublicFile(pathname, uploadsDir) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  // ":" abriria streams alternativos do NTFS no Windows (/index.html::$DATA).
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes(':')) return null;
  if (decoded === '/') decoded = '/index.html';
  else if (decoded === '/admin' || decoded === '/admin/') decoded = '/admin/index.html';
  const segments = decoded.split('/').filter(Boolean);
  // Nada de "..", nem arquivos/pastas ocultos (".env", ".gitkeep").
  if (!segments.length || segments.some((s) => s === '..' || s.startsWith('.'))) return null;
  const isUpload = segments[0] === 'uploads';
  const root = isUpload ? path.resolve(uploadsDir) : PUBLIC_DIR;
  const rel = isUpload ? segments.slice(1) : segments;
  if (!rel.length) return null;
  const filePath = path.resolve(root, ...rel);
  if (!filePath.startsWith(root + path.sep)) return null;
  return { root, filePath, urlPath: '/' + segments.join('/') };
}

export function serveStatic(req, res, pathname, { uploadsDir = getUploadsDir() } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendText(res, 405, 'Método não permitido.', { Allow: 'GET, HEAD' });
  }
  const target = resolvePublicFile(pathname, uploadsDir);
  if (!target) return notFound(res);

  let stat;
  let realPath;
  let realRoot;
  try {
    realPath = fs.realpathSync(target.filePath);
    realRoot = fs.realpathSync(target.root);
    stat = fs.statSync(realPath);
  } catch {
    return notFound(res);
  }
  if (!realPath.startsWith(realRoot + path.sep) || !stat.isFile()) return notFound(res);

  const ext = path.extname(realPath).toLowerCase();
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', cacheControl(target.urlPath));
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', stat.mtime.toUTCString());
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    return res.end();
  }
  res.statusCode = 200;
  res.setHeader('Content-Length', stat.size);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(realPath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
