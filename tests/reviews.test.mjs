// Testes das avaliações de clientes (API pública, painel, stats e exclusão de produto).
// Usam banco em memória, uploads numa pasta temporária e porta aleatória (listen(0)):
// não tocam no banco real nem no servidor da porta 3000.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, mock, test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.COOKIE_SECURE;
delete process.env.TRUST_PROXY;

const { createAppServer } = await import('../server/server.js');
const { openDatabase } = await import('../server/db.js');
const { upsertAdmin } = await import('../server/auth.js');
const { loginLimiter, loginIpLimiter } = await import('../server/routes/auth.js');
const { reviewLimiter, reviewDailyLimiter, reviewInvalidLimiter } = await import('../server/routes/reviews.js');

const ADMIN = 'admin_reviews';
const PASS = 'senha-forte-789';
const PNG_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const JPG_URL = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString('base64')}`;
const WEBP_URL = `data:image/webp;base64,${Buffer.concat([
  Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(14),
]).toString('base64')}`;
const SVG_URL = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;
const GIF_URL = `data:image/gif;base64,${Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1').toString('base64')}`;

let db;
let server;
let port;
let uploadsDir;
let origin;

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-reviews-'));
  db = openDatabase(':memory:');
  await upsertAdmin(db, ADMIN, PASS);
  server = createAppServer({ db, uploadsDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  origin = `http://127.0.0.1:${port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

beforeEach(() => {
  loginLimiter.clear();
  loginIpLimiter.clear();
  reviewLimiter.clear();
  reviewDailyLimiter.clear();
  reviewInvalidLimiter.clear();
  db.exec('DELETE FROM reviews; DELETE FROM events; DELETE FROM products; DELETE FROM categories; DELETE FROM sessions;');
  fs.rmSync(path.join(uploadsDir, 'reviews'), { recursive: true, force: true });
});

function request(method, reqPath, { headers = {}, json, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    let payload = body;
    if (json !== undefined) {
      payload = JSON.stringify(json);
      h['Content-Type'] ??= 'application/json';
    }
    if (payload !== undefined) h['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        if ((res.headers['content-type'] || '').includes('json')) {
          try { parsed = JSON.parse(text); } catch { /* ignora */ }
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json: parsed });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function session() {
  const r = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: PASS } });
  assert.equal(r.status, 200, r.text);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  const csrf = r.json.csrfToken;
  const call = (method, p, json, extra = {}) =>
    request(method, p, { json, headers: { Cookie: cookie, ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf }), ...extra } });
  return { cookie, csrf, call };
}

async function mkProduct(a, data) {
  const r = await a.call('POST', '/api/admin/products', data);
  assert.equal(r.status, 201, r.text);
  return r.json;
}

const postReview = (json, headers = { Origin: origin }) => request('POST', '/api/reviews', { json, headers });

const reviewFiles = () => {
  const dir = path.join(uploadsDir, 'reviews');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

/** Insere avaliações direto no banco (para testes de listagem sem esbarrar no limite por IP). */
function seedReview(productId, productName, rating, createdAt, author = 'Cliente') {
  return Number(db.prepare(`INSERT INTO reviews (author, product_id, product_name, rating, comment, created_at)
    VALUES (?, ?, ?, ?, NULL, ?)`).run(author, productId, productName, rating, createdAt).lastInsertRowid);
}

describe('POST /api/reviews', () => {
  let product;
  beforeEach(async () => {
    product = await mkProduct(await session(), { name: 'LED 15.000LM' });
    reviewLimiter.clear();
    reviewDailyLimiter.clear();
    reviewInvalidLimiter.clear();
  });

  test('cria avaliação sem fotos: 201 com o formato do contrato', async () => {
    const r = await postReview({ author: '  Maria  ', productId: product.id, rating: 5, comment: 'Ficou ótimo\r\nRecomendo', website: '' });
    assert.equal(r.status, 201, r.text);
    const { review } = r.json;
    assert.deepEqual(Object.keys(review).sort(), ['author', 'comment', 'createdAt', 'id', 'images', 'product', 'rating']);
    assert.equal(review.author, 'Maria');
    assert.equal(review.rating, 5);
    assert.equal(review.comment, 'Ficou ótimo\nRecomendo');
    assert.deepEqual(review.product, { id: product.id, name: 'LED 15.000LM' });
    assert.deepEqual(review.images, []);
    assert.match(review.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const row = db.prepare('SELECT * FROM reviews WHERE id = ?').get(review.id);
    assert.equal(row.product_name, 'LED 15.000LM');
  });

  test('comentário vazio ou ausente vira null; rating e productId aceitam texto de dígitos', async () => {
    let r = await postReview({ author: 'Ana', productId: product.id, rating: 4, comment: '   ' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.review.comment, null);
    r = await postReview({ author: 'Bia', productId: String(product.id), rating: '3' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.review.comment, null);
    assert.equal(r.json.review.rating, 3);
  });

  test('cria avaliação com 3 fotos (PNG, JPEG, WebP): arquivos gravados e servidos', async () => {
    const r = await postReview({ author: 'Carlos', productId: product.id, rating: 4, images: [PNG_URL, JPG_URL, WEBP_URL] });
    assert.equal(r.status, 201, r.text);
    const { review } = r.json;
    assert.equal(review.images.length, 3);
    const exts = ['png', 'jpg', 'webp'];
    review.images.forEach((img, i) => {
      assert.match(img.url, new RegExp(`^/uploads/reviews/${review.id}-[0-9a-f]{8}\\.${exts[i]}$`));
    });
    assert.equal(reviewFiles().length, 3);
    const file = await request('GET', review.images[0].url);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'image/png');
    assert.equal(file.headers['cache-control'], 'public, max-age=300');
  });

  test('4 fotos: 400 VALIDATION e nada gravado', async () => {
    const r = await postReview({ author: 'Carlos', productId: product.id, rating: 4, images: [PNG_URL, PNG_URL, PNG_URL, PNG_URL] });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'VALIDATION');
    assert.ok(r.json.error.fields.images);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
    assert.equal(reviewFiles().length, 0);
  });

  test('imagem inválida, SVG e GIF: 415; base64 inválido e lista malformada: 400; nada gravado', async () => {
    const base = { author: 'Carlos', productId: product.id, rating: 4 };
    for (const bad of [SVG_URL, GIF_URL, `data:image/png;base64,${Buffer.from('não é imagem').toString('base64')}`]) {
      const r = await postReview({ ...base, images: [PNG_URL, bad] });
      assert.equal(r.status, 415, bad.slice(0, 30));
      assert.equal(r.json.error.code, 'UNSUPPORTED_MEDIA');
    }
    for (const images of [['data:image/png;base64,@@@'], ['http://x/y.png'], 'nao-lista', [1]]) {
      const r = await postReview({ ...base, images });
      assert.equal(r.status, 400, JSON.stringify(images));
      assert.ok(r.json.error.fields.images);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
    assert.equal(reviewFiles().length, 0);
  });

  test('nota 0, 6, 3.5, "3.5", null e ausente: 400', async () => {
    for (const rating of [0, 6, 3.5, '3.5', null, undefined, -1, true]) {
      const r = await postReview({ author: 'Maria', productId: product.id, rating });
      assert.equal(r.status, 400, String(rating));
      assert.ok(r.json.error.fields.rating);
    }
  });

  test('produto inativo, inexistente ou inválido: 400', async () => {
    const inactive = await mkProduct(await session(), { name: 'Antigo', active: false });
    for (const productId of [inactive.id, 999999, 0, null, undefined, 'abc', 1.5]) {
      const r = await postReview({ author: 'Maria', productId, rating: 5 });
      assert.equal(r.status, 400, String(productId));
      assert.ok(r.json.error.fields.productId);
    }
  });

  test('nome curto, longo, invisível, com controle ou ausente: 400', async () => {
    for (const author of ['A', ' B ', 'x'.repeat(61), '​​​', '   ', 'Ma\u0000ria', 'Ma\nria', 'Ma\u007fria', undefined, 42]) {
      const r = await postReview({ author, productId: product.id, rating: 5 });
      assert.equal(r.status, 400, JSON.stringify(author));
      assert.ok(r.json.error.fields.author);
    }
    const ok = await postReview({ author: 'x'.repeat(60), productId: product.id, rating: 5 });
    assert.equal(ok.status, 201, ok.text);
  });

  test('comentário com mais de 1000 caracteres ou com controle: 400; 1000 aceito', async () => {
    for (const comment of ['x'.repeat(1001), 'ok\u0000', 'ok\u001b[31m', 42]) {
      const r = await postReview({ author: 'Maria', productId: product.id, rating: 5, comment });
      assert.equal(r.status, 400, JSON.stringify(comment).slice(0, 30));
      assert.ok(r.json.error.fields.comment);
    }
    const ok = await postReview({ author: 'Maria', productId: product.id, rating: 5, comment: 'x'.repeat(1000) });
    assert.equal(ok.status, 201, ok.text);
  });

  test('nome com controle bidi, marca de direção ou U+2028/U+2029: 400 (também em produto e categoria)', async () => {
    const bad = ['Ma\u202eria', 'Ma\u2066ria\u2069', 'Ma\u200eria', 'Ma\u200fria', 'Ma\u061cria', 'Ma\u2028ria', 'Ma\u2029ria', '\u2028Maria'];
    for (const author of bad) {
      const r = await postReview({ author, productId: product.id, rating: 5 });
      assert.equal(r.status, 400, JSON.stringify(author));
      assert.equal(r.json.error.code, 'VALIDATION');
      assert.ok(r.json.error.fields.author);
    }
    reviewInvalidLimiter.clear();
    const a = await session();
    for (const name of ['LED \u202eH4', 'LED\u2028H4']) {
      const p = await a.call('POST', '/api/admin/products', { name });
      assert.equal(p.status, 400, JSON.stringify(name));
      assert.ok(p.json.error.fields.name);
      const c = await a.call('POST', '/api/admin/categories', { name });
      assert.equal(c.status, 400, JSON.stringify(name));
      assert.ok(c.json.error.fields.name);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  });

  test('comentário com controle bidi: 400; U+2028/U+2029 viram quebra de linha', async () => {
    for (const comment of ['ok \u202e', 'ok \u2067x\u2069']) {
      const r = await postReview({ author: 'Maria', productId: product.id, rating: 5, comment });
      assert.equal(r.status, 400, JSON.stringify(comment));
      assert.ok(r.json.error.fields.comment);
    }
    const ok = await postReview({ author: 'Maria', productId: product.id, rating: 5, comment: 'Linha 1\u2028Linha 2\u2029Linha 3' });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.json.review.comment, 'Linha 1\nLinha 2\nLinha 3');
  });

  test('comentário sem caractere visível (U+200B, espaços Unicode) vira null', async () => {
    for (const comment of ['\u200b\u200b\u200b', ' \u200b\u3000\u00a0\n\u200b ']) {
      reviewLimiter.clear();
      const r = await postReview({ author: 'Maria', productId: product.id, rating: 5, comment });
      assert.equal(r.status, 201, r.text);
      assert.equal(r.json.review.comment, null);
    }
  });

  test('honeypot preenchido: 400 e nada gravado', async () => {
    const r = await postReview({ author: 'Bot', productId: product.id, rating: 5, website: 'http://spam.example' });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.website);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  });

  test('Origin ausente, diferente ou "null": 403 FORBIDDEN', async () => {
    const body = { author: 'Maria', productId: product.id, rating: 5 };
    for (const headers of [{}, { Origin: 'http://evil.example' }, { Origin: 'null' }, { Origin: `http://localhost:${port + 1}` }]) {
      const r = await postReview(body, headers);
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.json.error.code, 'FORBIDDEN');
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  });

  test('JSON obrigatório (415) e corpo acima de 14 MB: 413', async () => {
    const r = await request('POST', '/api/reviews', { body: 'author=x', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 415);
    // Só o Content-Length declarado (sem corpo): a conexão é fechada para não ser reaproveitada.
    const big = await request('POST', '/api/reviews', {
      headers: { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': String(14 * 1024 * 1024 + 1), Connection: 'close' },
    });
    assert.equal(big.status, 413);
  });

  test('limite por IP: a 4ª avaliação em 10 min recebe 429 com Retry-After; erros não contam', async () => {
    const body = { author: 'Maria', productId: product.id, rating: 5 };
    assert.equal((await postReview({ ...body, rating: 9 })).status, 400);
    for (let i = 0; i < 3; i++) assert.equal((await postReview(body)).status, 201);
    const r = await postReview(body);
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(r.headers['retry-after']) > 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 3);
  });

  test('20 tentativas inválidas em 10 min: a 21ª recebe 429 mesmo com corpo válido, sem ler o corpo', async () => {
    const body = { author: 'Maria', productId: product.id, rating: 5 };
    for (let i = 0; i < 20; i++) assert.equal((await postReview({ ...body, rating: 9 })).status, 400, `tentativa ${i + 1}`);
    const r = await postReview(body);
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(r.headers['retry-after']) > 0);
    // Corpo de 14 MB declarado: 429 (não 413), porque o corpo nem chega a ser lido.
    const big = await request('POST', '/api/reviews', {
      headers: { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': String(14 * 1024 * 1024 + 1), Connection: 'close' },
    });
    assert.equal(big.status, 429);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
    // O limite de envios válidos não foi gasto pelas tentativas inválidas.
    reviewInvalidLimiter.clear();
    for (let i = 0; i < 3; i++) assert.equal((await postReview(body)).status, 201);
    assert.equal((await postReview(body)).status, 429);
  });

  test('429 do limite de envios não conta como tentativa inválida', async () => {
    const body = { author: 'Maria', productId: product.id, rating: 5 };
    for (let i = 0; i < 3; i++) assert.equal((await postReview(body)).status, 201);
    for (let i = 0; i < 25; i++) assert.equal((await postReview(body)).status, 429);
    assert.equal(reviewInvalidLimiter.hits.size, 0);
  });

  test('limite diário por IP: 10 por dia', async () => {
    const body = { author: 'Maria', productId: product.id, rating: 5 };
    for (let i = 0; i < 10; i++) {
      reviewLimiter.clear();
      assert.equal((await postReview(body)).status, 201, `envio ${i + 1}`);
    }
    reviewLimiter.clear();
    const r = await postReview(body);
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'RATE_LIMITED');
  });

  test('XSS é guardado e devolvido como texto puro', async () => {
    const author = '<img src=x onerror=alert(1)>';
    const comment = '<script>alert("x")</script> & "aspas"';
    const r = await postReview({ author, productId: product.id, rating: 5, comment });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.review.author, author);
    assert.equal(r.json.review.comment, comment);
    const list = await request('GET', '/api/reviews');
    assert.equal(list.json.reviews[0].author, author);
    assert.equal(list.json.reviews[0].comment, comment);
    assert.match(list.headers['content-type'], /^application\/json/);
    assert.equal(list.headers['x-content-type-options'], 'nosniff');
  });

  test('falha ao gravar a 2ª foto: apaga a 1ª e não cria a avaliação', async () => {
    let calls = 0;
    const original = fs.writeFileSync;
    const spy = mock.method(fs, 'writeFileSync', function (...args) {
      calls++;
      if (calls === 2) throw Object.assign(new Error('disco cheio'), { code: 'ENOSPC' });
      return original.apply(this, args);
    });
    const errors = mock.method(console, 'error', () => {});
    try {
      const r = await postReview({ author: 'Maria', productId: product.id, rating: 5, images: [PNG_URL, JPG_URL, WEBP_URL] });
      assert.equal(r.status, 500);
    } finally {
      spy.mock.restore();
      errors.mock.restore();
    }
    assert.equal(calls, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_images').get().n, 0);
    assert.equal(reviewFiles().length, 0);
  });
});

describe('GET /api/reviews', () => {
  test('sem avaliações: lista vazia, média null e distribuição zerada', async () => {
    const r = await request('GET', '/api/reviews');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, {
      reviews: [],
      summary: { count: 0, average: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } },
      hasMore: false,
    });
  });

  test('resumo, distribuição, ordem (mais recentes primeiro), paginação e hasMore', async () => {
    const p = await mkProduct(await session(), { name: 'Farol' });
    const ratings = [5, 5, 4, 3, 5, 1, 4];
    ratings.forEach((rating, i) => seedReview(p.id, 'Farol', rating, new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), `C${i}`));

    const first = await request('GET', '/api/reviews?limit=3&offset=0');
    assert.equal(first.status, 200);
    assert.deepEqual(first.json.summary, { count: 7, average: 3.9, distribution: { 1: 1, 2: 0, 3: 1, 4: 2, 5: 3 } });
    assert.deepEqual(first.json.reviews.map((r) => r.author), ['C6', 'C5', 'C4']);
    assert.equal(first.json.hasMore, true);

    const last = await request('GET', '/api/reviews?limit=3&offset=6');
    assert.deepEqual(last.json.reviews.map((r) => r.author), ['C0']);
    assert.equal(last.json.hasMore, false);

    const exact = await request('GET', '/api/reviews?limit=3&offset=4');
    assert.equal(exact.json.reviews.length, 3);
    assert.equal(exact.json.hasMore, false);

    const def = await request('GET', '/api/reviews');
    assert.equal(def.json.reviews.length, 7);
    assert.equal(def.json.hasMore, false);
  });

  test('padrão 12, máximo 50; limit/offset inválidos: 400', async () => {
    const p = await mkProduct(await session(), { name: 'Farol' });
    for (let i = 0; i < 13; i++) seedReview(p.id, 'Farol', 5, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString());
    const r = await request('GET', '/api/reviews');
    assert.equal(r.json.reviews.length, 12);
    assert.equal(r.json.hasMore, true);
    assert.equal((await request('GET', '/api/reviews?limit=50')).status, 200);
    for (const q of ['limit=0', 'limit=51', 'limit=abc', 'limit=2.5', 'offset=-1', 'offset=x']) {
      const bad = await request('GET', `/api/reviews?${q}`);
      assert.equal(bad.status, 400, q);
      assert.equal(bad.json.error.code, 'VALIDATION');
    }
  });

  test('método errado: 405 com Allow', async () => {
    const r = await request('PUT', '/api/reviews');
    assert.equal(r.status, 405);
    assert.match(r.headers.allow, /GET/);
    assert.match(r.headers.allow, /POST/);
  });
});

describe('painel: avaliações', () => {
  test('GET /api/admin/reviews exige sessão e devolve { reviews, total }', async () => {
    assert.equal((await request('GET', '/api/admin/reviews')).status, 401);
    const a = await session();
    const p = await mkProduct(a, { name: 'Farol' });
    seedReview(p.id, 'Farol', 5, '2026-01-01T00:00:00.000Z', 'Antigo');
    seedReview(p.id, 'Farol', 4, '2026-02-01T00:00:00.000Z', 'Novo');
    const r = await a.call('GET', '/api/admin/reviews?limit=1');
    assert.equal(r.status, 200);
    assert.equal(r.json.total, 2);
    assert.deepEqual(r.json.reviews.map((x) => x.author), ['Novo']);
  });

  test('DELETE exige sessão e CSRF, apaga registro e arquivos; inexistente: 404', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Farol' });
    const created = await postReview({ author: 'Maria', productId: p.id, rating: 5, images: [PNG_URL, JPG_URL] });
    assert.equal(created.status, 201, created.text);
    const id = created.json.review.id;
    assert.equal(reviewFiles().length, 2);

    assert.equal((await request('DELETE', `/api/admin/reviews/${id}`)).status, 401);
    const noCsrf = await request('DELETE', `/api/admin/reviews/${id}`, { headers: { Cookie: a.cookie } });
    assert.equal(noCsrf.status, 403);
    const badOrigin = await a.call('DELETE', `/api/admin/reviews/${id}`, undefined, { Origin: 'http://evil.example' });
    assert.equal(badOrigin.status, 403);
    assert.equal(reviewFiles().length, 2);

    const del = await a.call('DELETE', `/api/admin/reviews/${id}`);
    assert.equal(del.status, 204);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_images').get().n, 0);
    assert.equal(reviewFiles().length, 0);

    assert.equal((await a.call('DELETE', `/api/admin/reviews/${id}`)).status, 404);
    assert.equal((await a.call('DELETE', '/api/admin/reviews/01')).status, 404);
  });

  test('stats ganha reviews { total, average, last7d }', async () => {
    const a = await session();
    let s = await a.call('GET', '/api/admin/stats');
    assert.deepEqual(s.json.reviews, { total: 0, average: null, last7d: 0 });
    const p = await mkProduct(a, { name: 'Farol' });
    seedReview(p.id, 'Farol', 5, new Date().toISOString());
    seedReview(p.id, 'Farol', 4, new Date().toISOString());
    seedReview(p.id, 'Farol', 4, new Date(Date.now() - 10 * 86_400_000).toISOString());
    s = await a.call('GET', '/api/admin/stats');
    assert.deepEqual(s.json.reviews, { total: 3, average: 4.3, last7d: 2 });
  });

  test('excluir o produto mantém a avaliação com product.id null e o nome original', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Kit Xenon' });
    const created = await postReview({ author: 'Maria', productId: p.id, rating: 5 });
    assert.equal(created.status, 201, created.text);
    assert.equal((await a.call('PUT', `/api/admin/products/${p.id}`, { name: 'Kit Xenon 2' })).status, 200);
    assert.equal((await a.call('DELETE', `/api/admin/products/${p.id}`)).status, 204);
    const r = await request('GET', '/api/reviews');
    assert.equal(r.json.reviews.length, 1);
    assert.deepEqual(r.json.reviews[0].product, { id: null, name: 'Kit Xenon' });
  });
});

describe('migração', () => {
  test('é idempotente: abrir o mesmo banco duas vezes mantém as avaliações', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-reviews-db-'));
    const file = path.join(dir, 'x.db');
    try {
      let d = openDatabase(file);
      d.prepare("INSERT INTO reviews (author, product_name, rating, created_at) VALUES ('A', 'P', 5, '2026-01-01T00:00:00.000Z')").run();
      d.close();
      d = openDatabase(file);
      assert.equal(d.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 1);
      assert.throws(() => d.prepare("INSERT INTO reviews (author, product_name, rating, created_at) VALUES ('A', 'P', 6, 'x')").run());
      d.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
