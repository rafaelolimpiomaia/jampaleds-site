// Testes do carrinho (POST /api/carts e página /carrinho/<id>-<code>).
// Banco em memória e porta aleatória: não tocam no banco real nem no servidor da porta 3000.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.PUBLIC_URL;
delete process.env.TRUST_PROXY;

const { createAppServer } = await import('../server/server.js');
const { openDatabase } = await import('../server/db.js');
const { insertCart, monthKey, validateCart } = await import('../server/carts.js');
const { cartLimiter, cartDailyLimiter, cartInvalidLimiter } = await import('../server/routes/carts.js');

let db;
let server;
let origin;
let uploadsDir;
let ids;

function addProduct(name, priceCents, { active = 1, image = null, categoryId = null } = {}) {
  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO products (name, slug, category_id, price_cents, image_path, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(name, name.toLowerCase().replace(/\W+/g, '-'), categoryId, priceCents, image, active, now, now);
  return Number(info.lastInsertRowid);
}

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-carts-'));
  db = openDatabase(':memory:');
  const now = new Date().toISOString();
  const cat = Number(db.prepare('INSERT INTO categories (name, slug, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('Lâmpadas', 'lampadas', now, now).lastInsertRowid);
  ids = {
    led: addProduct('LED 40.000LM <b>Premium</b>', 39990, { image: 'uploads/products/a.jpg', categoryId: cat }),
    fita: addProduct('Fita de painel', 6500),
    semPreco: addProduct('Kit sob consulta', null),
    inativo: addProduct('Produto antigo', 1000, { active: 0 }),
  };
  server = createAppServer({ db, uploadsDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

beforeEach(() => {
  cartLimiter.clear();
  cartDailyLimiter.clear();
  cartInvalidLimiter.clear();
});

function post(body, headers = { Origin: origin }) {
  return fetch(`${origin}/api/carts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /api/carts', () => {
  test('grava o carrinho e devolve número do mês e link', async () => {
    const res = await post({ name: '  Ana   Souza ', website: '', items: [
      { productId: ids.led, qty: 2 }, { productId: ids.fita, qty: 1 }, { productId: ids.led, qty: 1 },
    ] });
    assert.equal(res.status, 201);
    const { cart } = await res.json();
    assert.ok(Number.isInteger(cart.number) && cart.number >= 1);
    assert.match(cart.ref, /^\d+-[a-z2-9]{10}$/);
    assert.equal(cart.url, `${origin}/carrinho/${cart.ref}`);
    const row = db.prepare('SELECT * FROM carts WHERE id = ?').get(Number(cart.ref.split('-')[0]));
    assert.equal(row.customer_name, 'Ana Souza');
    assert.equal(row.total_cents, 39990 * 3 + 6500);
    const items = db.prepare('SELECT product_id, qty FROM cart_items WHERE cart_id = ? ORDER BY position').all(row.id);
    assert.deepEqual(items.map((i) => [i.product_id, i.qty]), [[ids.led, 3], [ids.fita, 1]]);
  });

  test('o número do pedido sobe dentro do mês e recomeça no mês seguinte', () => {
    const data = validateCart(db, { name: 'Bia', items: [{ productId: ids.fita, qty: 1 }] });
    const a = insertCart(db, data, new Date('2030-03-31T12:00:00Z'));
    const b = insertCart(db, data, new Date('2030-03-31T13:00:00Z'));
    // 01/04 01:00 UTC ainda é 31/03 em João Pessoa (UTC-3).
    const c = insertCart(db, data, new Date('2030-04-01T01:00:00Z'));
    const d = insertCart(db, data, new Date('2030-04-01T04:00:00Z'));
    assert.deepEqual([a.number, b.number, c.number, d.number], [1, 2, 3, 1]);
    assert.equal(monthKey(new Date('2030-04-01T04:00:00Z')), '2030-04');
  });

  test('recusa nome vazio, carrinho vazio, produto inativo e quantidade inválida', async () => {
    const cases = [
      [{ name: '', items: [{ productId: ids.fita, qty: 1 }] }, 'name'],
      [{ name: 'Ana', items: [] }, 'items'],
      [{ name: 'Ana', items: [{ productId: ids.inativo, qty: 1 }] }, 'items'],
      [{ name: 'Ana', items: [{ productId: ids.fita, qty: 100 }] }, 'items'],
      [{ name: 'Ana', items: [{ productId: 'x', qty: 1 }] }, 'items'],
      [{ name: 'Ana', website: 'spam', items: [{ productId: ids.fita, qty: 1 }] }, 'website'],
    ];
    for (const [body, field] of cases) {
      const res = await post(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      const { error } = await res.json();
      assert.ok(error.fields[field], `${field}: ${JSON.stringify(error.fields)}`);
    }
  });

  test('exige Origin do próprio site', async () => {
    const body = { name: 'Ana', items: [{ productId: ids.fita, qty: 1 }] };
    assert.equal((await post(body, {})).status, 403);
    assert.equal((await post(body, { Origin: 'https://outro.site' })).status, 403);
  });

  test('limita 5 carrinhos a cada 10 minutos por IP', async () => {
    const body = { name: 'Ana', items: [{ productId: ids.fita, qty: 1 }] };
    for (let i = 0; i < 5; i += 1) assert.equal((await post(body)).status, 201);
    const res = await post(body);
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get('retry-after')) > 0);
  });
});

describe('GET /carrinho/<ref>', () => {
  test('mostra título com o nome, cards do catálogo, quantidade, unitário e total', async () => {
    const created = await (await post({ name: 'Carla <script>', items: [
      { productId: ids.led, qty: 2 }, { productId: ids.semPreco, qty: 1 },
    ] })).json();
    const res = await fetch(created.cart.url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('x-robots-tag'), /noindex/);
    const html = await res.text();
    assert.match(html, /<h1[^>]*><span class="cart-title__lead">Carrinho de compras de<\/span> <span class="cart-title__name">Carla &lt;script&gt;<\/span><\/h1>/);
    assert.ok(!html.includes('<script'), 'sem scripts e com HTML escapado');
    assert.match(html, new RegExp(`Pedido № ${created.cart.number}`));
    assert.match(html, /<li class="product-card cart-card">/);
    assert.match(html, /<span class="cart-card__qty" aria-hidden="true">×2<\/span>/);
    assert.match(html, /<img src="\/uploads\/products\/a\.jpg"/);
    assert.match(html, /<p class="product-category">Lâmpadas<\/p>/);
    assert.match(html, /<h3 class="product-name">LED 40\.000LM &lt;b&gt;Premium&lt;\/b&gt;<\/h3>/);
    assert.match(html, /<li>40\.000 LM<\/li>/);
    assert.match(html, /R\$\s399,90<span class="cart-card__unit"> cada<\/span>/);
    assert.match(html, /<dt>Quantidade<\/dt><dd>2<\/dd>/);
    assert.match(html, /<dt>Subtotal<\/dt><dd>R\$\s799,80<\/dd>/);
    assert.match(html, /Preço a confirmar/);
    // Comanda: uma linha por produto (quantidade, nome escapado, subtotal), cliente e total.
    assert.match(html, /<span class="cart-receipt__qty">2×<\/span>\s*<span class="cart-receipt__name">LED 40\.000LM &lt;b&gt;Premium&lt;\/b&gt;<\/span>\s*<span class="cart-receipt__amount">R\$\s799,80<\/span>/);
    assert.match(html, /<dt>Cliente<\/dt><dd>Carla &lt;script&gt;<\/dd>/);
    assert.match(html, /<dt>Total <span>\(3 itens\)<\/span><\/dt><dd>R\$\s799,80<\/dd>/);
    assert.match(html, /Produtos sem preço no catálogo não entram no total/);
    assert.match(html, /<meta property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/uploads\/products\/a\.jpg">/);
  });

  test('código errado ou formato inválido dá 404', async () => {
    const created = await (await post({ name: 'Ana', items: [{ productId: ids.fita, qty: 1 }] })).json();
    const id = created.cart.ref.split('-')[0];
    for (const ref of [`${id}-aaaaaaaaaa`, 'abc', '999999-aaaaaaaaaa', `${id}`]) {
      const res = await fetch(`${origin}/carrinho/${ref}`);
      assert.equal(res.status, 404, ref);
      assert.match(await res.text(), /Carrinho não encontrado/);
    }
  });

  test('POST na página não é permitido', async () => {
    const created = await (await post({ name: 'Ana', items: [{ productId: ids.fita, qty: 1 }] })).json();
    const res = await fetch(created.cart.url, { method: 'POST', headers: { Origin: origin } });
    assert.equal(res.status, 405);
  });
});
