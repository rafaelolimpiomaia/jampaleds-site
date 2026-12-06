// Carrinhos enviados pelo site: validação, gravação com número do pedido no mês e leitura pelo link.
// Sem login: o cliente informa só o nome. O link /carrinho/<id>-<code> mostra o carrinho para a loja.
import crypto from 'node:crypto';
import { readName, validationError } from './catalog.js';
import { HttpError } from './http-utils.js';
import { imageUrl } from './images.js';

export const CART_MAX_ITEMS = 60;
export const CART_MAX_QTY = 99;
const NAME_MAX = 60;
const CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const monthFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit' });

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function toInteger(value) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return Number.isInteger(value) ? value : NaN;
}

/** "AAAA-MM" no horário de Brasília (o número do pedido recomeça a cada mês). */
export function monthKey(date = new Date()) {
  return monthFormat.format(date).slice(0, 7);
}

function newCode() {
  let code = '';
  for (const b of crypto.randomBytes(10)) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

/**
 * Valida o corpo de POST /api/carts. Itens repetidos são somados, na ordem do primeiro aparecimento.
 * Nome e preço vêm do catálogo (o preço enviado pelo navegador é ignorado).
 */
export function validateCart(db, body) {
  const fields = {};
  const out = {};

  if (has(body, 'website') && body.website !== '' && body.website !== null && body.website !== undefined) {
    fields.website = 'Deixe este campo em branco.';
  }
  out.name = readName(typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ') : body.name, fields, { key: 'name', max: NAME_MAX });

  const raw = body.items;
  if (!Array.isArray(raw) || !raw.length) {
    fields.items = 'Adicione pelo menos um produto ao carrinho.';
  } else if (raw.length > CART_MAX_ITEMS) {
    fields.items = `O carrinho pode ter até ${CART_MAX_ITEMS} produtos.`;
  } else {
    const merged = new Map();
    for (const item of raw) {
      const productId = toInteger(item?.productId);
      const qty = toInteger(item?.qty);
      if (!(productId >= 1) || !(qty >= 1 && qty <= CART_MAX_QTY)) {
        fields.items = `Cada produto precisa de um código válido e quantidade de 1 a ${CART_MAX_QTY}.`;
        break;
      }
      merged.set(productId, Math.min((merged.get(productId) || 0) + qty, CART_MAX_QTY));
    }
    if (!fields.items) {
      const ids = [...merged.keys()];
      const rows = db.prepare(`
        SELECT id, name, price_cents FROM products
         WHERE active = 1 AND id IN (${ids.map(() => '?').join(', ')})`).all(...ids);
      const byId = new Map(rows.map((r) => [r.id, r]));
      if (ids.some((id) => !byId.has(id))) {
        fields.items = 'Algum produto do carrinho saiu do catálogo. Atualize a página e confira o carrinho.';
      } else {
        out.items = ids.map((id) => {
          const row = byId.get(id);
          const price = Number.isInteger(row.price_cents) && row.price_cents > 0 ? row.price_cents : null;
          return { productId: id, name: row.name, priceCents: price, qty: merged.get(id) };
        });
      }
    }
  }

  if (Object.keys(fields).length) throw validationError(fields);
  out.totalCents = out.items.reduce((sum, item) => sum + (item.priceCents ? item.priceCents * item.qty : 0), 0);
  return out;
}

/** Grava o carrinho com o próximo número do mês. Devolve { id, code, number }. */
export function insertCart(db, data, now = new Date()) {
  const month = monthKey(now);
  const code = newCode();
  db.exec('BEGIN IMMEDIATE');
  try {
    const number = db.prepare('SELECT COALESCE(MAX(month_seq), 0) + 1 AS n FROM carts WHERE month_key = ?').get(month).n;
    const info = db.prepare(`
      INSERT INTO carts (code, customer_name, month_key, month_seq, total_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(code, data.name, month, number, data.totalCents, now.toISOString());
    const id = Number(info.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO cart_items (cart_id, position, product_id, product_name, price_cents, qty)
      VALUES (?, ?, ?, ?, ?, ?)`);
    data.items.forEach((item, index) => insertItem.run(id, index + 1, item.productId, item.name, item.priceCents, item.qty));
    db.exec('COMMIT');
    return { id, code, number };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const cartRef = (cart) => `${cart.id}-${cart.code}`;

/**
 * Carrinho pelo link ("<id>-<code>"), com os produtos na ordem do envio. Foto e categoria vêm do
 * catálogo atual (como o site mostra); nome e preço, do momento do envio. 404 se o código não bater.
 */
export function getCartByRef(db, ref) {
  const m = /^([1-9]\d{0,14})-([a-z2-9]{10})$/.exec(String(ref || ''));
  const row = m ? db.prepare('SELECT * FROM carts WHERE id = ?').get(Number(m[1])) : undefined;
  if (!row || row.code.length !== 10 || !crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(row.code))) {
    throw new HttpError('NOT_FOUND', 'Carrinho não encontrado.');
  }
  const items = db.prepare(`
    SELECT i.position, i.product_id, i.product_name, i.price_cents, i.qty,
           p.image_path, p.image_alt, p.active, c.name AS category_name
      FROM cart_items i
      LEFT JOIN products p ON p.id = i.product_id
      LEFT JOIN categories c ON c.id = p.category_id
     WHERE i.cart_id = ? ORDER BY i.position`).all(row.id).map((r) => ({
    position: r.position,
    name: r.product_name,
    category: r.category_name ?? null,
    priceCents: r.price_cents ?? null,
    qty: r.qty,
    image: r.image_path ? { url: imageUrl(r.image_path), alt: r.image_alt || r.product_name } : null,
    available: r.product_id != null && r.active === 1,
  }));
  return {
    id: row.id,
    ref: cartRef(row),
    number: row.month_seq,
    month: row.month_key,
    customerName: row.customer_name,
    totalCents: row.total_cents,
    createdAt: row.created_at,
    items,
  };
}
