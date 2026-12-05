// API pública: health, produtos ativos, categorias e eventos de clique no WhatsApp.
import { listCategories, listProducts } from '../catalog.js';
import { nowIso } from '../db.js';
import { HttpError, getClientIp, readJson, sendJson, sendNoContent } from '../http-utils.js';
import { SlidingWindowLimiter } from '../rate-limit.js';

const EVENT_CONTEXTS = new Set([
  'hero', 'product', 'header', 'floating', 'about', 'catalog', 'faq',
  'contact', 'final', 'footer', 'reviews', 'search',
]);

export const eventLimiter = new SlidingWindowLimiter({ windowMs: 60_000, max: 30 });

export function registerPublicRoutes(router) {
  router.add('GET', '/api/health', (req, res) => sendJson(res, 200, { ok: true }));

  router.add('GET', '/api/products', (req, res, { db, url }) => {
    const products = listProducts(db, {
      status: 'active',
      category: url.searchParams.get('category') || '',
      q: url.searchParams.get('q') || '',
    });
    sendJson(res, 200, { products });
  });

  router.add('GET', '/api/categories', (req, res, { db }) => {
    sendJson(res, 200, { categories: listCategories(db, { onlyWithActive: true }) });
  });

  router.add('POST', '/api/events', async (req, res, { db }) => {
    const ip = getClientIp(req);
    if (eventLimiter.hit(ip)) {
      throw new HttpError('RATE_LIMITED', 'Muitos eventos em pouco tempo. Tente novamente em instantes.', {
        headers: { 'Retry-After': String(eventLimiter.retryAfter(ip)) },
      });
    }
    const body = await readJson(req, { limit: 4 * 1024, allowText: true });
    const fields = {};
    if (body.type !== 'whatsapp_click') fields.type = 'Tipo de evento inválido.';
    const context = body.context ?? null;
    if (context !== null && !EVENT_CONTEXTS.has(context)) fields.context = 'Contexto inválido.';
    let productId = body.productId ?? null;
    if (productId !== null && (!Number.isInteger(productId) || productId < 1)) fields.productId = 'Produto inválido.';
    if (Object.keys(fields).length) throw new HttpError('VALIDATION', 'Evento inválido.', { fields });
    // Produto inexistente não invalida o clique; apenas não é vinculado.
    if (productId !== null && !db.prepare('SELECT 1 FROM products WHERE id = ?').get(productId)) productId = null;
    db.prepare('INSERT INTO events (type, context, product_id, created_at) VALUES (?, ?, ?, ?)')
      .run('whatsapp_click', context, productId, nowIso());
    sendNoContent(res);
  });
}
