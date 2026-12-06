// Imagens de produto e de avaliações: decodificação do data URL, checagem por magic bytes, gravação e exclusão segura.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { IMAGE_MAX_BYTES, getUploadsDir } from './config.js';
import { HttpError } from './http-utils.js';

// No banco, o caminho é relativo à raiz servida: "uploads/products/<arquivo>" ou "uploads/reviews/<arquivo>".
const DB_PREFIX = 'uploads/';

export function ensureUploadDirs(uploadsDir = getUploadsDir()) {
  fs.mkdirSync(path.join(uploadsDir, 'products'), { recursive: true });
  fs.mkdirSync(path.join(uploadsDir, 'reviews'), { recursive: true });
}

/** Identifica o tipo real pelos primeiros bytes. */
export function detectImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Converte o data URL em Buffer validado. Lança 400/413/415. */
export function decodeImageDataUrl(data) {
  if (typeof data !== 'string' || !data) {
    throw new HttpError('VALIDATION', 'Envie a imagem.', { fields: { data: 'Envie a imagem.' } });
  }
  const match = /^data:([\w.+-]+\/[\w.+-]+)?(?:;[\w=.+-]+)*;base64,(.*)$/s.exec(data);
  if (!match) {
    throw new HttpError('VALIDATION', 'Formato de imagem inválido.', { fields: { data: 'Use um data URL em base64.' } });
  }
  const b64 = match[2].replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
    throw new HttpError('VALIDATION', 'Imagem com base64 inválido.', { fields: { data: 'Base64 inválido.' } });
  }
  if (Math.floor((b64.length * 3) / 4) - 2 > IMAGE_MAX_BYTES) {
    throw new HttpError('PAYLOAD_TOO_LARGE', 'A imagem deve ter no máximo 4 MB.');
  }
  return validateImageBuffer(Buffer.from(b64, 'base64'));
}

/** Confere tamanho e tipo real (magic bytes) da imagem. Lança 400/413/415; devolve { buf, ext }. */
export function validateImageBuffer(buf) {
  if (!buf.length) {
    throw new HttpError('VALIDATION', 'A imagem está vazia.', { fields: { data: 'A imagem está vazia.' } });
  }
  if (buf.length > IMAGE_MAX_BYTES) throw new HttpError('PAYLOAD_TOO_LARGE', 'A imagem deve ter no máximo 4 MB.');
  const ext = detectImageType(buf);
  if (!ext) throw new HttpError('UNSUPPORTED_MEDIA', 'Formato não suportado. Envie JPEG, PNG ou WebP.');
  return { buf, ext };
}

/** Caminho absoluto de uma imagem guardada no banco, ou null se estiver fora dos uploads. */
export function resolveImagePath(uploadsDir, relPath) {
  if (!relPath || typeof relPath !== 'string' || !relPath.startsWith(DB_PREFIX)) return null;
  const root = path.resolve(uploadsDir);
  const resolved = path.resolve(root, relPath.slice(DB_PREFIX.length));
  return resolved.startsWith(root + path.sep) ? resolved : null;
}

/** Grava a imagem em uploads/<folder> com nome "<id>-<hex8>.<ext>" e devolve o caminho guardado no banco. */
function saveUploadedImage(uploadsDir, folder, ownerId, buf, ext) {
  ensureUploadDirs(uploadsDir);
  const fileName = `${ownerId}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, folder, fileName), buf, { flag: 'wx' });
  return `${DB_PREFIX}${folder}/${fileName}`;
}

/** Grava a imagem do produto com nome gerado no servidor e devolve o caminho guardado no banco. */
export function saveProductImage(uploadsDir, productId, buf, ext) {
  return saveUploadedImage(uploadsDir, 'products', productId, buf, ext);
}

/** Grava a foto da avaliação com nome gerado no servidor e devolve o caminho guardado no banco. */
export function saveReviewImage(uploadsDir, reviewId, buf, ext) {
  return saveUploadedImage(uploadsDir, 'reviews', reviewId, buf, ext);
}

/** Apaga o arquivo só se o caminho resolvido estiver dentro do diretório de uploads. */
export function deleteImageFile(uploadsDir, relPath) {
  const resolved = resolveImagePath(uploadsDir, relPath);
  if (!resolved) return;
  try {
    fs.unlinkSync(resolved);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Falha ao apagar imagem: ${err.code || err.message}`);
  }
}

export function imageUrl(relPath) {
  return relPath ? `/${relPath.split(path.sep).join('/')}` : null;
}
