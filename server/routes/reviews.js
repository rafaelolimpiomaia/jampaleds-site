// API pública de avaliações: lista com resumo e envio de nova avaliação (com até 3 fotos).
import { REVIEW_BODY_LIMIT } from '../config.js';
import { HttpError, assertSameOrigin, getClientIp, readJson, sendJson } from '../http-utils.js';
import { SlidingWindowLimiter } from '../rate-limit.js';
import { getReview, insertReview, listReviews, readPagination, reviewSummary, validateReview } from '../reviews.js';

// Por IP, só em memória: 3 avaliações a cada 10 minutos e 10 por dia.
export const reviewLimiter = new SlidingWindowLimiter({ windowMs: 10 * 60_000, max: 3 });
export const reviewDailyLimiter = new SlidingWindowLimiter({ windowMs: 24 * 60 * 60_000, max: 10 });
// Por IP: 20 respostas 4xx (exceto 429) a cada 10 minutos; depois, 429 sem ler o corpo.
export const reviewInvalidLimiter = new SlidingWindowLimiter({ windowMs: 10 * 60_000, max: 20 });

const RATE_MESSAGE = 'Você enviou muitas avaliações em pouco tempo. Tente novamente mais tarde.';
const INVALID_MESSAGE = 'Muitas tentativas inválidas em pouco tempo. Tente novamente mais tarde.';

/** Origin obrigatório e igual ao host (o envio não usa sessão nem token CSRF). */
function requireSameOrigin(req) {
  if (req.headers.origin === undefined) throw new HttpError('FORBIDDEN', 'Origem da requisição não permitida.');
  assertSameOrigin(req);
}

/** Envio de avaliação: limites de envio por IP, validação e gravação. */
async function createReview(req, res, { db, uploadsDir }, ip) {
  requireSameOrigin(req);
  // A tentativa conta antes de ler o corpo (envios simultâneos não escapam do limite);
  // se a avaliação não for criada, o registro é desfeito.
  const limitedBy = reviewDailyLimiter.hit(ip) ? reviewDailyLimiter : reviewLimiter.hit(ip) ? reviewLimiter : null;
  if (limitedBy) {
    if (limitedBy === reviewLimiter) reviewDailyLimiter.release(ip);
    throw new HttpError('RATE_LIMITED', RATE_MESSAGE, { headers: { 'Retry-After': String(limitedBy.retryAfter(ip)) } });
  }
  let id;
  try {
    const data = validateReview(db, await readJson(req, { limit: REVIEW_BODY_LIMIT }));
    id = insertReview(db, uploadsDir, data);
  } catch (err) {
    reviewLimiter.release(ip);
    reviewDailyLimiter.release(ip);
    throw err;
  }
  sendJson(res, 201, { review: getReview(db, id) });
}

export function registerReviewRoutes(router) {
  router.add('GET', '/api/reviews', (req, res, { db, url }) => {
    const { limit, offset } = readPagination(url, { def: 12, max: 50 });
    const reviews = listReviews(db, { limit, offset });
    const summary = reviewSummary(db);
    sendJson(res, 200, { reviews, summary, hasMore: offset + reviews.length < summary.count });
  });

  router.add('POST', '/api/reviews', async (req, res, ctx) => {
    const ip = getClientIp(req);
    if (reviewInvalidLimiter.isLimited(ip)) {
      throw new HttpError('RATE_LIMITED', INVALID_MESSAGE, { headers: { 'Retry-After': String(reviewInvalidLimiter.retryAfter(ip)) } });
    }
    try {
      await createReview(req, res, ctx, ip);
    } catch (err) {
      if (err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 429) reviewInvalidLimiter.record(ip);
      throw err;
    }
  });
}
