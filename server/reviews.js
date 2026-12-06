// Avaliações de clientes: validação, gravação (com fotos), consultas, resumo e formato JSON.
import { BIDI_RE, CONTROL_EXCEPT_LINES_RE, CONTROL_MESSAGE, VISIBLE_RE, readName, validationError } from './catalog.js';
import { nowIso } from './db.js';
import { HttpError } from './http-utils.js';
import { decodeImageDataUrl, deleteImageFile, imageUrl, saveReviewImage } from './images.js';

export const REVIEW_MAX_IMAGES = 3;
const AUTHOR_MAX = 60;
const COMMENT_MAX = 1000;

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** Inteiro vindo como número ou como texto só de dígitos ("5"); senão, NaN. */
function toInteger(value) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return Number.isInteger(value) ? value : NaN;
}

/**
 * Valida o corpo de POST /api/reviews e decodifica as fotos (sem gravar nada).
 * Devolve { author, productId, productName, rating, comment, images: [{ buf, ext }] }.
 */
export function validateReview(db, body) {
  const fields = {};
  const out = {};

  if (has(body, 'website') && body.website !== '' && body.website !== null && body.website !== undefined) {
    fields.website = 'Deixe este campo em branco.';
  }

  out.author = readName(body.author, fields, { key: 'author', max: AUTHOR_MAX });

  const productId = toInteger(body.productId);
  const product = productId >= 1
    ? db.prepare('SELECT id, name FROM products WHERE id = ? AND active = 1').get(productId)
    : undefined;
  if (!product) fields.productId = 'Escolha um produto da lista.';
  else {
    out.productId = product.id;
    out.productName = product.name;
  }

  const rating = toInteger(body.rating);
  if (!(rating >= 1 && rating <= 5)) fields.rating = 'Escolha uma nota de 1 a 5 estrelas.';
  else out.rating = rating;

  // CRLF/CR e U+2028/U+2029 viram LF antes da validação; sem caractere visível vira null.
  const comment = typeof body.comment === 'string' ? body.comment.replace(/\r\n?|[\u2028\u2029]/g, '\n') : body.comment;
  if (comment === undefined || comment === null) out.comment = null;
  else if (typeof comment !== 'string') fields.comment = 'Comentário inválido.';
  else if (CONTROL_EXCEPT_LINES_RE.test(comment) || BIDI_RE.test(comment)) fields.comment = CONTROL_MESSAGE;
  else if (!VISIBLE_RE.test(comment)) out.comment = null;
  else if (comment.trim().length > COMMENT_MAX) fields.comment = `O comentário deve ter até ${COMMENT_MAX} caracteres.`;
  else out.comment = comment.trim();

  const images = body.images ?? [];
  if (!Array.isArray(images) || images.some((item) => typeof item !== 'string')) {
    fields.images = 'As fotos devem ser uma lista de imagens.';
  } else if (images.length > REVIEW_MAX_IMAGES) {
    fields.images = `Envie no máximo ${REVIEW_MAX_IMAGES} fotos.`;
  }

  if (Object.keys(fields).length) throw validationError(fields);

  // Mesma validação das imagens de produto (magic bytes JPEG/PNG/WebP, até 4 MB decodificada).
  out.images = images.map((data, index) => {
    try {
      return decodeImageDataUrl(data);
    } catch (err) {
      if (err instanceof HttpError && err.code === 'VALIDATION') {
        throw validationError({ images: `Foto ${index + 1}: ${err.fields?.data || err.message}` });
      }
      throw err;
    }
  });
  return out;
}

/**
 * Grava a avaliação e as fotos numa transação. Se qualquer gravação falhar, apaga os arquivos
 * já gravados e desfaz a avaliação. Devolve o id.
 */
export function insertReview(db, uploadsDir, data) {
  const saved = [];
  db.exec('BEGIN');
  try {
    const info = db.prepare(`
      INSERT INTO reviews (author, product_id, product_name, rating, comment, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(data.author, data.productId, data.productName, data.rating, data.comment, nowIso());
    const id = Number(info.lastInsertRowid);
    const insertImage = db.prepare('INSERT INTO review_images (review_id, path, sort_order) VALUES (?, ?, ?)');
    data.images.forEach(({ buf, ext }, index) => {
      const relPath = saveReviewImage(uploadsDir, id, buf, ext);
      saved.push(relPath);
      insertImage.run(id, relPath, index);
    });
    db.exec('COMMIT');
    return id;
  } catch (err) {
    db.exec('ROLLBACK');
    for (const relPath of saved) deleteImageFile(uploadsDir, relPath);
    throw err;
  }
}

function serializeReview(row, images) {
  return {
    id: row.id,
    author: row.author,
    rating: row.rating,
    comment: row.comment ?? null,
    product: { id: row.product_id ?? null, name: row.product_name },
    images: images.map((relPath) => ({ url: imageUrl(relPath) })),
    createdAt: row.created_at,
  };
}

/** Caminhos das fotos por avaliação, na ordem de envio. */
function imagesByReview(db, ids) {
  const map = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  const rows = db.prepare(`
    SELECT review_id, path FROM review_images
     WHERE review_id IN (${ids.map(() => '?').join(', ')})
     ORDER BY review_id, sort_order, id`).all(...ids);
  for (const row of rows) map.get(row.review_id).push(row.path);
  return map;
}

/** Avaliações, mais recentes primeiro. */
export function listReviews(db, { limit, offset }) {
  const rows = db.prepare('SELECT * FROM reviews ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?').all(limit, offset);
  const images = imagesByReview(db, rows.map((r) => r.id));
  return rows.map((row) => serializeReview(row, images.get(row.id)));
}

export function getReview(db, id) {
  const row = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
  if (!row) throw new HttpError('NOT_FOUND', 'Avaliação não encontrada.');
  return serializeReview(row, imagesByReview(db, [id]).get(id));
}

const roundAverage = (avg) => (avg == null ? null : Math.round(avg * 10) / 10);

/** Total, média (uma casa decimal ou null) e distribuição das notas. */
export function reviewSummary(db) {
  const rows = db.prepare('SELECT rating, COUNT(*) AS n FROM reviews GROUP BY rating').all();
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let sum = 0;
  for (const row of rows) {
    distribution[row.rating] = row.n;
    count += row.n;
    sum += row.rating * row.n;
  }
  return { count, average: count ? roundAverage(sum / count) : null, distribution };
}

/** Indicador do dashboard: total, média e avaliações dos últimos 7 dias. */
export function reviewStats(db) {
  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const row = db.prepare(`
    SELECT COUNT(*) AS total, AVG(rating) AS average,
           COALESCE(SUM(created_at >= ?), 0) AS last7d
      FROM reviews`).get(since7);
  return { total: row.total, average: roundAverage(row.average), last7d: row.last7d };
}

export function countReviews(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n;
}

/** Exclui a avaliação e as fotos. 404 se não existir. */
export function deleteReview(db, uploadsDir, id) {
  const row = db.prepare('SELECT id FROM reviews WHERE id = ?').get(id);
  if (!row) throw new HttpError('NOT_FOUND', 'Avaliação não encontrada.');
  const paths = db.prepare('SELECT path FROM review_images WHERE review_id = ?').all(id).map((r) => r.path);
  db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  for (const relPath of paths) deleteImageFile(uploadsDir, relPath);
}

/** Lê `limit` (1..max, padrão `def`) e `offset` (>= 0, padrão 0) da query. Valor inválido: 400. */
export function readPagination(url, { def, max }) {
  const fields = {};
  const parse = (key, fallback, min, top) => {
    const raw = url.searchParams.get(key);
    if (raw === null || raw.trim() === '') return fallback;
    const n = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
    if (!(n >= min && n <= top)) {
      fields[key] = top === Number.MAX_SAFE_INTEGER ? `Use um inteiro maior ou igual a ${min}.` : `Use um inteiro de ${min} a ${top}.`;
    }
    return n;
  };
  const limit = parse('limit', def, 1, max);
  const offset = parse('offset', 0, 0, Number.MAX_SAFE_INTEGER);
  if (Object.keys(fields).length) throw validationError(fields);
  return { limit, offset };
}
