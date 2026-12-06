// API do painel: estatísticas, CRUD de produtos e categorias, imagens e avaliações. Exige sessão; mutações exigem CSRF.
import { requireCsrf, requireSession } from '../auth.js';
import {
  getCategory, getProduct, getProductRow, insertCategory, insertProduct, listCategories, listProducts,
  replaceProductImage, updateCategory, updateProduct, validateCategory, validateImageAlt, validateProduct,
} from '../catalog.js';
import { IMAGE_BODY_LIMIT } from '../config.js';
import { nowIso } from '../db.js';
import { HttpError, parseId, readJson, sendJson, sendNoContent } from '../http-utils.js';
import { decodeImageDataUrl, deleteImageFile } from '../images.js';
import { countReviews, deleteReview, listReviews, readPagination, reviewStats } from '../reviews.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Envolve o handler com checagem de sessão e, nas rotas mutáveis, de CSRF/Origin. */
function guarded(handler) {
  return (req, res, ctx) => {
    const session = requireSession(ctx.db, req);
    if (MUTATING.has(req.method)) requireCsrf(req, session);
    return handler(req, res, { ...ctx, session });
  };
}

const productId = (params) => parseId(params.id, 'Produto não encontrado.');
const categoryId = (params) => parseId(params.id, 'Categoria não encontrada.');
const reviewId = (params) => parseId(params.id, 'Avaliação não encontrada.');

function requireProductRow(db, id) {
  const row = getProductRow(db, id);
  if (!row) throw new HttpError('NOT_FOUND', 'Produto não encontrado.');
  return row;
}

function getStats(db) {
  const products = db.prepare(`
    SELECT COUNT(*) AS total,
           COALESCE(SUM(active = 1), 0) AS active,
           COALESCE(SUM(active = 0), 0) AS inactive,
           COALESCE(SUM(featured = 1), 0) AS featured,
           COALESCE(SUM(image_path IS NULL), 0) AS withoutImage
      FROM products`).get();
  const categories = db.prepare(`
    SELECT COUNT(*) AS total,
           COALESCE(SUM(NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id)), 0) AS empty
      FROM categories c`).get();
  const now = Date.now();
  const since7 = new Date(now - 7 * 86_400_000).toISOString();
  const since30 = new Date(now - 30 * 86_400_000).toISOString();
  const count = (since) =>
    db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'whatsapp_click' AND created_at >= ?").get(since).n;
  const byContext = db.prepare(`
    SELECT context, COUNT(*) AS count FROM events
     WHERE type = 'whatsapp_click' AND created_at >= ?
     GROUP BY context ORDER BY count DESC, context`).all(since30);
  const topProducts = db.prepare(`
    SELECT p.id, p.name, COUNT(*) AS count FROM events e JOIN products p ON p.id = e.product_id
     WHERE e.type = 'whatsapp_click' AND e.created_at >= ?
     GROUP BY p.id ORDER BY count DESC, p.name LIMIT 5`).all(since30);
  const recent = db.prepare('SELECT id, name, updated_at FROM products ORDER BY updated_at DESC, id DESC LIMIT 5').all();
  return {
    products: { ...products },
    categories: { ...categories },
    whatsappClicks: {
      last7d: count(since7),
      last30d: count(since30),
      byContext: byContext.map((r) => ({ context: r.context, count: r.count })),
      topProducts: topProducts.map((r) => ({ id: r.id, name: r.name, count: r.count })),
    },
    recent: recent.map((r) => ({ id: r.id, name: r.name, updatedAt: r.updated_at })),
    reviews: reviewStats(db),
  };
}

export function registerAdminRoutes(router) {
  router.add('GET', '/api/admin/stats', guarded((req, res, { db }) => sendJson(res, 200, getStats(db))));

  // Produtos
  router.add('GET', '/api/admin/products', guarded((req, res, { db, url }) => {
    const status = url.searchParams.get('status') || 'all';
    if (!['active', 'inactive', 'all'].includes(status)) {
      throw new HttpError('VALIDATION', 'Filtro de status inválido.', { fields: { status: 'Use active, inactive ou all.' } });
    }
    const products = listProducts(db, {
      status,
      category: url.searchParams.get('category') || '',
      q: url.searchParams.get('q') || '',
      allowCategoryId: true,
    });
    sendJson(res, 200, { products });
  }));

  router.add('GET', '/api/admin/products/:id', guarded((req, res, { db, params }) => {
    sendJson(res, 200, getProduct(db, productId(params)));
  }));

  router.add('POST', '/api/admin/products', guarded(async (req, res, { db }) => {
    const data = validateProduct(db, await readJson(req));
    sendJson(res, 201, getProduct(db, insertProduct(db, data)));
  }));

  router.add('PUT', '/api/admin/products/:id', guarded(async (req, res, { db, params }) => {
    const id = productId(params);
    const body = await readJson(req);
    const row = requireProductRow(db, id);
    const data = validateProduct(db, body, { partial: true });
    if (Object.prototype.hasOwnProperty.call(body, 'imageAlt')) {
      const alt = validateImageAlt(body.imageAlt, 'imageAlt');
      if (!row.image_path) {
        throw new HttpError('VALIDATION', 'O produto não tem imagem.', {
          fields: { imageAlt: 'Envie uma imagem antes de definir o texto alternativo.' },
        });
      }
      // Vazio grava NULL: o alt passa a acompanhar o nome do produto.
      data.imageAlt = alt || null;
    }
    updateProduct(db, id, data);
    sendJson(res, 200, getProduct(db, id));
  }));

  router.add('DELETE', '/api/admin/products/:id', guarded((req, res, { db, params, uploadsDir }) => {
    const id = productId(params);
    const row = requireProductRow(db, id);
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
    deleteImageFile(uploadsDir, row.image_path);
    sendNoContent(res);
  }));

  router.add('POST', '/api/admin/products/:id/image', guarded(async (req, res, { db, params, uploadsDir }) => {
    const id = productId(params);
    const body = await readJson(req, { limit: IMAGE_BODY_LIMIT });
    const row = requireProductRow(db, id);
    const alt = validateImageAlt(body.alt);
    const { buf, ext } = decodeImageDataUrl(body.data);
    const { oldPath } = replaceProductImage(db, uploadsDir, row, buf, ext, alt);
    if (oldPath) deleteImageFile(uploadsDir, oldPath);
    sendJson(res, 200, getProduct(db, id));
  }));

  router.add('DELETE', '/api/admin/products/:id/image', guarded((req, res, { db, params, uploadsDir }) => {
    const id = productId(params);
    const row = requireProductRow(db, id);
    db.prepare('UPDATE products SET image_path = NULL, image_alt = NULL, updated_at = ? WHERE id = ?').run(nowIso(), id);
    deleteImageFile(uploadsDir, row.image_path);
    sendJson(res, 200, getProduct(db, id));
  }));

  // Categorias
  router.add('GET', '/api/admin/categories', guarded((req, res, { db }) => {
    sendJson(res, 200, { categories: listCategories(db) });
  }));

  router.add('POST', '/api/admin/categories', guarded(async (req, res, { db }) => {
    const data = validateCategory(await readJson(req));
    sendJson(res, 201, getCategory(db, insertCategory(db, data)));
  }));

  router.add('PUT', '/api/admin/categories/:id', guarded(async (req, res, { db, params }) => {
    const id = categoryId(params);
    const body = await readJson(req);
    getCategory(db, id);
    const data = validateCategory(body, { partial: true });
    updateCategory(db, id, data);
    sendJson(res, 200, getCategory(db, id));
  }));

  router.add('DELETE', '/api/admin/categories/:id', guarded((req, res, { db, params }) => {
    const id = categoryId(params);
    const category = getCategory(db, id);
    if (category.productCount > 0) {
      throw new HttpError('CONFLICT', 'A categoria ainda tem produtos. Mova ou exclua os produtos antes.');
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    sendNoContent(res);
  }));

  // Avaliações
  router.add('GET', '/api/admin/reviews', guarded((req, res, { db, url }) => {
    const { limit, offset } = readPagination(url, { def: 50, max: 100 });
    sendJson(res, 200, { reviews: listReviews(db, { limit, offset }), total: countReviews(db) });
  }));

  router.add('DELETE', '/api/admin/reviews/:id', guarded((req, res, { db, params, uploadsDir }) => {
    deleteReview(db, uploadsDir, reviewId(params));
    sendNoContent(res);
  }));
}
