// API pública do carrinho: o site envia nome e produtos; a resposta traz o número do pedido no mês e o link.
import { cartRef, insertCart, validateCart } from '../carts.js';
import { getPublicUrl } from '../config.js';
import { HttpError, assertSameOrigin, getClientIp, readJson, sendJson } from '../http-utils.js';
import { SlidingWindowLimiter } from '../rate-limit.js';

// Por IP, só em memória: 5 carrinhos a cada 10 minutos e 30 por dia.
export const cartLimiter = new SlidingWindowLimiter({ windowMs: 10 * 60_000, max: 5 });
export const cartDailyLimiter = new SlidingWindowLimiter({ windowMs: 24 * 60 * 60_000, max: 30 });
// Por IP: 20 respostas 4xx (exceto 429) a cada 10 minutos; depois, 429 sem ler o corpo.
export const cartInvalidLimiter = new SlidingWindowLimiter({ windowMs: 10 * 60_000, max: 20 });

const RATE_MESSAGE = 'Você enviou muitos pedidos em pouco tempo. Tente novamente mais tarde ou chame a loja no WhatsApp.';
const INVALID_MESSAGE = 'Muitas tentativas inválidas em pouco tempo. Tente novamente mais tarde.';
const CART_BODY_LIMIT = 32 * 1024;

async function createCart(req, res, { db }, ip) {
  if (req.headers.origin === undefined) throw new HttpError('FORBIDDEN', 'Origem da requisição não permitida.');
  assertSameOrigin(req);
  // A tentativa conta antes de ler o corpo; se o carrinho não for gravado, o registro é desfeito.
  const limitedBy = cartDailyLimiter.hit(ip) ? cartDailyLimiter : cartLimiter.hit(ip) ? cartLimiter : null;
  if (limitedBy) {
    if (limitedBy === cartLimiter) cartDailyLimiter.release(ip);
    throw new HttpError('RATE_LIMITED', RATE_MESSAGE, { headers: { 'Retry-After': String(limitedBy.retryAfter(ip)) } });
  }
  let created;
  try {
    created = insertCart(db, validateCart(db, await readJson(req, { limit: CART_BODY_LIMIT })));
  } catch (err) {
    cartLimiter.release(ip);
    cartDailyLimiter.release(ip);
    throw err;
  }
  const ref = cartRef(created);
  sendJson(res, 201, { cart: { number: created.number, ref, url: `${getPublicUrl(req)}/carrinho/${ref}` } });
}

export function registerCartRoutes(router) {
  router.add('POST', '/api/carts', async (req, res, ctx) => {
    const ip = getClientIp(req);
    if (cartInvalidLimiter.isLimited(ip)) {
      throw new HttpError('RATE_LIMITED', INVALID_MESSAGE, { headers: { 'Retry-After': String(cartInvalidLimiter.retryAfter(ip)) } });
    }
    try {
      await createCart(req, res, ctx, ip);
    } catch (err) {
      if (err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 429) cartInvalidLimiter.record(ip);
      throw err;
    }
  });
}
