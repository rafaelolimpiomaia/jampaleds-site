// Regras do catálogo: validação, slugs, consultas, escrita e formato JSON de produtos e categorias.
import { normalizeText, nowIso } from './db.js';
import { HttpError } from './http-utils.js';
import { deleteImageFile, imageUrl, saveProductImage } from './images.js';

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

export function slugify(text) {
  const slug = normalizeText(text).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/g, '');
  return slug || 'item';
}

/** Slug único na tabela; se já existir, acrescenta -2, -3... */
export function uniqueSlug(db, table, name, excludeId = null) {
  const base = slugify(name);
  const stmt = db.prepare(`SELECT id FROM ${table} WHERE slug = ? AND id IS NOT ?`);
  let candidate = base;
  for (let n = 2; stmt.get(candidate, excludeId); n++) candidate = `${base}-${n}`;
  return candidate;
}

export function validationError(fields) {
  return new HttpError('VALIDATION', 'Verifique os campos informados.', { fields });
}

// Caracteres de controle C0 e DEL (o SQLite trunca o texto no NUL). A descrição aceita \n e \t.
export const CONTROL_RE = /[\u0000-\u001f\u007f]/;
export const CONTROL_EXCEPT_LINES_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/;
// Controles bidi (U+202A–U+202E, U+2066–U+2069): proibidos em nomes e comentários.
export const BIDI_RE = /[\u202a-\u202e\u2066-\u2069]/;
// Nomes também recusam as marcas de direção (U+200E, U+200F, U+061C) e os separadores U+2028/U+2029.
export const NAME_FORMAT_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c\u2028\u2029]/;
export const CONTROL_MESSAGE = 'Remova os caracteres de controle (invisíveis) do texto.';
// Caractere visível: não é espaço/separador, controle, formatação (U+200B...), marca solta nem "preenchimento".
export const VISIBLE_RE = /[^\s\p{Z}\p{Cc}\p{Cf}\p{M}\u115f\u1160\u2800\u3164\uffa0]/u;

/** Lê um nome (sem espaços nas pontas, sem controle nem bidi, com caractere visível). `key` e `max` servem a outros campos de nome. */
export function readName(value, fields, { key = 'name', max = 120 } = {}) {
  if (typeof value !== 'string') {
    fields[key] = 'Informe o nome.';
    return undefined;
  }
  const name = value.trim();
  if (CONTROL_RE.test(name) || NAME_FORMAT_RE.test(value)) fields[key] = CONTROL_MESSAGE;
  else if (!VISIBLE_RE.test(name)) fields[key] = 'O nome precisa ter pelo menos um caractere visível.';
  else if (name.length < 2 || name.length > max) fields[key] = `O nome deve ter de 2 a ${max} caracteres.`;
  return name;
}

function readSortOrder(value, fields) {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isInteger(n) || n < 0 || n > 9999) {
    fields.sortOrder = 'A ordem deve ser um número inteiro de 0 a 9999.';
    return undefined;
  }
  return n;
}

function readBool(value, key, fields) {
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  fields[key] = 'Use verdadeiro ou falso.';
  return undefined;
}

/** Valida o corpo de categoria. `partial` permite omitir campos (PUT). */
export function validateCategory(body, { partial = false } = {}) {
  const fields = {};
  const out = {};
  if (has(body, 'name') || !partial) out.name = readName(body.name, fields);
  if (has(body, 'sortOrder')) out.sortOrder = readSortOrder(body.sortOrder, fields);
  else if (!partial) out.sortOrder = 0;
  if (Object.keys(fields).length) throw validationError(fields);
  return out;
}

/** Valida o corpo de produto. `partial` permite omitir campos (PUT). */
export function validateProduct(db, body, { partial = false } = {}) {
  const fields = {};
  const out = {};

  if (has(body, 'name') || !partial) out.name = readName(body.name, fields);

  if (has(body, 'categoryId')) {
    let id = body.categoryId;
    if (id === '' || id === null) out.categoryId = null;
    else {
      if (typeof id === 'string' && /^\d+$/.test(id.trim())) id = Number(id.trim());
      if (!Number.isInteger(id) || id < 1 || !db.prepare('SELECT 1 FROM categories WHERE id = ?').get(id)) {
        fields.categoryId = 'Categoria não encontrada.';
      } else out.categoryId = id;
    }
  } else if (!partial) out.categoryId = null;

  if (has(body, 'description')) {
    // CRLF/CR de clientes Windows vira LF antes da validação.
    const d = typeof body.description === 'string' ? body.description.replace(/\r\n?/g, '\n') : body.description;
    if (d === null) out.description = null;
    else if (typeof d !== 'string') fields.description = 'Descrição inválida.';
    else if (CONTROL_EXCEPT_LINES_RE.test(d)) fields.description = CONTROL_MESSAGE;
    else if (d.trim().length > 2000) fields.description = 'A descrição deve ter até 2000 caracteres.';
    else out.description = d.trim() || null;
  } else if (!partial) out.description = null;

  if (has(body, 'specs')) {
    const s = body.specs;
    if (s === null) out.specs = null;
    else if (!Array.isArray(s) || s.some((item) => typeof item !== 'string')) {
      fields.specs = 'As especificações devem ser uma lista de textos.';
    } else {
      const items = s.map((item) => item.trim()).filter(Boolean);
      if (items.some((item) => CONTROL_RE.test(item))) fields.specs = CONTROL_MESSAGE;
      else if (items.length > 20) fields.specs = 'Use no máximo 20 especificações.';
      else if (items.some((item) => item.length > 160)) fields.specs = 'Cada especificação deve ter até 160 caracteres.';
      else out.specs = items.length ? JSON.stringify(items) : null;
    }
  } else if (!partial) out.specs = null;

  if (has(body, 'priceCents')) {
    const p = body.priceCents;
    if (p === null) out.priceCents = null;
    else if (!Number.isInteger(p) || p < 0 || p > 100_000_000) {
      fields.priceCents = 'O preço deve ser um inteiro em centavos de 0 a 100000000, ou nulo.';
    } else out.priceCents = p;
  } else if (!partial) out.priceCents = null;

  if (has(body, 'featured')) out.featured = readBool(body.featured, 'featured', fields);
  else if (!partial) out.featured = 0;

  if (has(body, 'active')) out.active = readBool(body.active, 'active', fields);
  else if (!partial) out.active = 1;

  if (has(body, 'sortOrder')) out.sortOrder = readSortOrder(body.sortOrder, fields);
  else if (!partial) out.sortOrder = 0;

  if (Object.keys(fields).length) throw validationError(fields);
  return out;
}

/** Valida o texto alternativo da imagem; `field` é o nome usado em `fields` no erro. */
export function validateImageAlt(value, field = 'alt') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw validationError({ [field]: 'Texto alternativo inválido.' });
  const alt = value.trim();
  if (CONTROL_RE.test(alt)) throw validationError({ [field]: CONTROL_MESSAGE });
  if (alt.length > 200) throw validationError({ [field]: 'O texto alternativo deve ter até 200 caracteres.' });
  return alt;
}

const PRODUCT_SELECT = `
  SELECT p.*, c.name AS category_name, c.slug AS category_slug
    FROM products p LEFT JOIN categories c ON c.id = p.category_id`;
const PRODUCT_ORDER = 'ORDER BY p.featured DESC, p.sort_order, jl_sortkey(p.name), p.id';

function parseSpecs(raw) {
  if (!raw) return null;
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.length ? list.map(String) : null;
  } catch {
    return null;
  }
}

export function serializeProduct(row) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    category: row.category_id ? { id: row.category_id, name: row.category_name, slug: row.category_slug } : null,
    description: row.description ?? null,
    specs: parseSpecs(row.specs),
    image: row.image_path ? { url: imageUrl(row.image_path), alt: row.image_alt || row.name } : null,
    priceCents: row.price_cents ?? null,
    featured: Boolean(row.featured),
    active: Boolean(row.active),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getProductRow(db, id) {
  return db.prepare(`${PRODUCT_SELECT} WHERE p.id = ?`).get(id);
}

export function getProduct(db, id) {
  const row = getProductRow(db, id);
  if (!row) throw new HttpError('NOT_FOUND', 'Produto não encontrado.');
  return serializeProduct(row);
}

function escapeLike(text) {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Lista produtos. `status`: active|inactive|all. `category`: slug (ou id numérico, no painel).
 * `q` ignora acentos e maiúsculas e procura em nome, descrição, specs e categoria.
 */
export function listProducts(db, { status = 'active', category = '', q = '', allowCategoryId = false } = {}) {
  const where = [];
  const params = [];
  if (status === 'active') where.push('p.active = 1');
  else if (status === 'inactive') where.push('p.active = 0');
  const cat = String(category || '').trim();
  if (cat) {
    if (allowCategoryId && /^\d+$/.test(cat)) {
      where.push('p.category_id = ?');
      params.push(Number(cat));
    } else {
      where.push('c.slug = ?');
      params.push(cat);
    }
  }
  const term = normalizeText(String(q || '').trim()).slice(0, 200);
  if (term) {
    where.push(`jl_norm(p.name || ' ' || COALESCE(p.description, '') || ' ' || jl_specs(p.specs) || ' ' || COALESCE(c.name, '')) LIKE ? ESCAPE '\\'`);
    params.push(`%${escapeLike(term)}%`);
  }
  const sql = `${PRODUCT_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${PRODUCT_ORDER}`;
  return db.prepare(sql).all(...params).map(serializeProduct);
}

const CATEGORY_SELECT = `
  SELECT c.id, c.name, c.slug, c.sort_order,
         COUNT(p.id) AS product_count,
         COALESCE(SUM(p.active), 0) AS active_count
    FROM categories c LEFT JOIN products p ON p.category_id = c.id`;

function serializeCategory(row, { activeOnly = false } = {}) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    sortOrder: row.sort_order,
    productCount: activeOnly ? row.active_count : row.product_count,
    activeProductCount: row.active_count,
  };
}

/**
 * Lista categorias. `onlyWithActive` (API pública) devolve só as que têm produto ativo
 * e conta só os ativos em `productCount`, para não revelar produtos inativos.
 */
export function listCategories(db, { onlyWithActive = false } = {}) {
  const having = onlyWithActive ? 'HAVING COALESCE(SUM(p.active), 0) > 0' : '';
  return db.prepare(`${CATEGORY_SELECT} GROUP BY c.id ${having} ORDER BY c.sort_order, jl_sortkey(c.name), c.id`)
    .all().map((row) => serializeCategory(row, { activeOnly: onlyWithActive }));
}

export function getCategory(db, id) {
  const row = db.prepare(`${CATEGORY_SELECT} WHERE c.id = ? GROUP BY c.id`).get(id);
  if (!row) throw new HttpError('NOT_FOUND', 'Categoria não encontrada.');
  return serializeCategory(row);
}

// ---- Escrita (usada pela API do painel e pelo importador do catálogo) ----

/** Recusa nome igual ao de outra categoria, ignorando acentos e maiúsculas ("Faróis" = "FAROIS"). */
export function assertCategoryNameFree(db, name, excludeId = null) {
  const clash = db.prepare('SELECT id FROM categories WHERE jl_norm(name) = ? AND id IS NOT ?').get(normalizeText(name), excludeId);
  if (clash) throw new HttpError('CONFLICT', 'Já existe uma categoria com esse nome.');
}

/** Cria a categoria a partir de dados já validados por validateCategory. Devolve o id. */
export function insertCategory(db, data) {
  assertCategoryNameFree(db, data.name);
  const now = nowIso();
  const info = db.prepare('INSERT INTO categories (name, slug, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(data.name, uniqueSlug(db, 'categories', data.name), data.sortOrder, now, now);
  return Number(info.lastInsertRowid);
}

/** Atualiza a categoria com dados já validados (parciais). */
export function updateCategory(db, id, data) {
  const sets = [];
  const values = [];
  if ('name' in data) {
    assertCategoryNameFree(db, data.name, id);
    sets.push('name = ?', 'slug = ?');
    values.push(data.name, uniqueSlug(db, 'categories', data.name, id));
  }
  if ('sortOrder' in data) {
    sets.push('sort_order = ?');
    values.push(data.sortOrder);
  }
  sets.push('updated_at = ?');
  values.push(nowIso(), id);
  db.prepare(`UPDATE categories SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

/**
 * Cria o produto a partir de dados já validados por validateProduct. `sourceRef` (opcional)
 * liga o produto ao item do catálogo importado; não é exposto na API. Devolve o id.
 */
export function insertProduct(db, data, { sourceRef = null } = {}) {
  const now = nowIso();
  const info = db.prepare(`
    INSERT INTO products (name, slug, category_id, description, specs, price_cents, featured, active, sort_order, source_ref, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    data.name, uniqueSlug(db, 'products', data.name), data.categoryId, data.description, data.specs,
    data.priceCents, data.featured, data.active, data.sortOrder, sourceRef, now, now,
  );
  return Number(info.lastInsertRowid);
}

const PRODUCT_COLUMNS = {
  name: 'name', categoryId: 'category_id', description: 'description', specs: 'specs',
  priceCents: 'price_cents', featured: 'featured', active: 'active', sortOrder: 'sort_order', imageAlt: 'image_alt',
};

/** Atualiza o produto com dados já validados (parciais); um novo nome gera novo slug. */
export function updateProduct(db, id, data) {
  const sets = [];
  const values = [];
  for (const [key, column] of Object.entries(PRODUCT_COLUMNS)) {
    if (key in data) {
      sets.push(`${column} = ?`);
      values.push(data[key]);
    }
  }
  if ('name' in data) {
    sets.push('slug = ?');
    values.push(uniqueSlug(db, 'products', data.name, id));
  }
  sets.push('updated_at = ?');
  values.push(nowIso(), id);
  db.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

/**
 * Grava a imagem (buffer já validado por validateImageBuffer) com nome gerado no servidor
 * e aponta o produto para ela. Sem `alt`, grava NULL e o JSON usa o nome atual do produto.
 * Devolve { relPath, oldPath }; quem chama apaga o arquivo antigo.
 */
export function replaceProductImage(db, uploadsDir, row, buf, ext, alt) {
  const relPath = saveProductImage(uploadsDir, row.id, buf, ext);
  try {
    db.prepare('UPDATE products SET image_path = ?, image_alt = ?, updated_at = ? WHERE id = ?')
      .run(relPath, alt || null, nowIso(), row.id);
  } catch (err) {
    deleteImageFile(uploadsDir, relPath);
    throw err;
  }
  return { relPath, oldPath: row.image_path && row.image_path !== relPath ? row.image_path : null };
}
