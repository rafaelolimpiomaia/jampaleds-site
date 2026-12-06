// QA das avaliações (rodada de ponta a ponta): concorrência, arquivos no disco, arredondamento da média,
// snapshot do nome do produto, travessia de caminho nos uploads e coerência da documentação.
// Banco em memória, uploads temporários e porta aleatória: não toca no banco real nem na porta 3000.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.COOKIE_SECURE;
delete process.env.TRUST_PROXY;

const { createAppServer } = await import('../server/server.js');
const { openDatabase } = await import('../server/db.js');
const { upsertAdmin } = await import('../server/auth.js');
const { loginLimiter, loginIpLimiter } = await import('../server/routes/auth.js');
const { reviewLimiter, reviewDailyLimiter } = await import('../server/routes/reviews.js');

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'admin_reviews_qa';
const PASS = 'senha-forte-qa-123';
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const jpgUrl = (extra = Buffer.alloc(0)) => `data:image/jpeg;base64,${Buffer.concat([JPG_BYTES, extra]).toString('base64')}`;

let db;
let server;
let port;
let uploadsDir;
let origin;

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-reviews-qa-'));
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
  db.exec('DELETE FROM reviews; DELETE FROM events; DELETE FROM products; DELETE FROM categories; DELETE FROM sessions;');
  fs.rmSync(path.join(uploadsDir, 'reviews'), { recursive: true, force: true });
});

function request(method, reqPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    let payload;
    if (json !== undefined) {
      payload = JSON.stringify(json);
      h['Content-Type'] ??= 'application/json';
      h['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let parsed = null;
        if ((res.headers['content-type'] || '').includes('json')) {
          try { parsed = JSON.parse(buf.toString('utf8')); } catch { /* ignora */ }
        }
        resolve({ status: res.statusCode, headers: res.headers, buf, text: buf.toString('utf8'), json: parsed });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function session() {
  const r = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: PASS }, headers: { Origin: origin } });
  assert.equal(r.status, 200, r.text);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  const csrf = r.json.csrfToken;
  return {
    call: (method, p, json) => request(method, p, {
      json,
      headers: { Cookie: cookie, Origin: origin, ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf }) },
    }),
  };
}

async function mkProduct(a, data) {
  const r = await a.call('POST', '/api/admin/products', data);
  assert.equal(r.status, 201, r.text);
  return r.json;
}

const postReview = (json) => request('POST', '/api/reviews', { json, headers: { Origin: origin } });
const reviewFiles = () => {
  const dir = path.join(uploadsDir, 'reviews');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};
const seed = (productId, name, rating, at) => Number(db.prepare(`INSERT INTO reviews
  (author, product_id, product_name, rating, comment, created_at) VALUES ('Cliente', ?, ?, ?, NULL, ?)`)
  .run(productId, name, rating, at).lastInsertRowid);

describe('QA avaliações: envio', () => {
  let a;
  let product;
  beforeEach(async () => {
    a = await session();
    product = await mkProduct(a, { name: 'LED 15.000LM' });
  });

  test('3 envios simultâneos além do limite: exatamente 3 criadas e o resto 429', async () => {
    const body = { author: 'Maria', productId: product.id, rating: 5 };
    const results = await Promise.all(Array.from({ length: 6 }, () => postReview(body)));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 201, 429, 429, 429]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 3);
  });

  test('fotos: ordem de envio preservada; servidas como imagem com nosniff; HTML disfarçado de JPEG vira só bytes de imagem', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const r = await postReview({
      author: 'Foto', productId: product.id, rating: 4,
      images: [jpgUrl(Buffer.from('um')), jpgUrl(Buffer.from('dois')), jpgUrl(html)],
    });
    assert.equal(r.status, 201, r.text);
    const urls = r.json.review.images.map((i) => i.url);
    assert.equal(urls.length, 3);
    for (const u of urls) assert.match(u, /^\/uploads\/reviews\/\d+-[0-9a-f]{8}\.jpg$/);
    const bodies = [];
    for (const u of urls) {
      const g = await request('GET', u);
      assert.equal(g.status, 200);
      assert.equal(g.headers['content-type'], 'image/jpeg');
      assert.equal(g.headers['x-content-type-options'], 'nosniff');
      bodies.push(g.buf);
    }
    assert.ok(bodies[0].subarray(-2).equals(Buffer.from('um')));
    assert.ok(bodies[1].subarray(-4).equals(Buffer.from('dois')));
    // O mesmo conteúdo, escrito como .html, nunca é servido: a extensão vem dos magic bytes.
    assert.equal(reviewFiles().filter((f) => !f.endsWith('.jpg')).length, 0);
    // HTML puro com Content-Type de imagem não passa.
    const bad = await postReview({
      author: 'Foto', productId: product.id, rating: 4,
      images: [`data:image/jpeg;base64,${html.toString('base64')}`],
    });
    assert.equal(bad.status, 415);
  });

  test('nome com acento e emoji, comentário com quebras de linha: ida e volta sem alteração (CRLF vira LF)', async () => {
    const r = await postReview({ author: 'José 😀 Ávila', productId: product.id, rating: 5, comment: 'linha 1\r\nlinha 2\n\nlinha 4 ção 🚗' });
    assert.equal(r.status, 201, r.text);
    const list = (await request('GET', '/api/reviews')).json;
    assert.equal(list.reviews[0].author, 'José 😀 Ávila');
    assert.equal(list.reviews[0].comment, 'linha 1\nlinha 2\n\nlinha 4 ção 🚗');
  });

  test('XSS no nome e no comentário volta como texto puro na lista pública e na do painel', async () => {
    const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const r = await postReview({ author: xss, productId: product.id, rating: 3, comment: xss });
    assert.equal(r.status, 201, r.text);
    const pub = (await request('GET', '/api/reviews')).json.reviews[0];
    const adm = (await a.call('GET', '/api/admin/reviews')).json.reviews[0];
    for (const rev of [pub, adm]) {
      assert.equal(rev.author, xss);
      assert.equal(rev.comment, xss);
    }
  });

  test('renomear o produto depois do envio não muda product.name (snapshot); excluir mantém o nome e zera o id', async () => {
    const r = await postReview({ author: 'Ana', productId: product.id, rating: 5 });
    assert.equal(r.status, 201);
    assert.equal((await a.call('PUT', `/api/admin/products/${product.id}`, { name: 'Nome novo' })).status, 200);
    let rev = (await request('GET', '/api/reviews')).json.reviews[0];
    assert.deepEqual(rev.product, { id: product.id, name: 'LED 15.000LM' });
    assert.equal((await a.call('DELETE', `/api/admin/products/${product.id}`)).status, 204);
    rev = (await request('GET', '/api/reviews')).json.reviews[0];
    assert.deepEqual(rev.product, { id: null, name: 'LED 15.000LM' });
  });

  test('desativar o produto depois de listado: novo envio recebe 400 em productId', async () => {
    assert.equal((await a.call('PUT', `/api/admin/products/${product.id}`, { active: false })).status, 200);
    const r = await postReview({ author: 'Ana', productId: product.id, rating: 5 });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.productId);
  });
});

describe('QA avaliações: resumo e painel', () => {
  let a;
  beforeEach(async () => {
    a = await session();
  });

  test('média com 1 casa: 5,4,4 = 4.3; 5,5,4 = 4.7; 1,2 = 1.5; público e painel concordam', async () => {
    const now = new Date().toISOString();
    for (const [ratings, expected] of [[[5, 4, 4], 4.3], [[5, 5, 4], 4.7], [[1, 2], 1.5], [[3], 3]]) {
      db.exec('DELETE FROM reviews');
      for (const rating of ratings) seed(null, 'X', rating, now);
      const pub = (await request('GET', '/api/reviews')).json.summary;
      const stats = (await a.call('GET', '/api/admin/stats')).json.reviews;
      assert.equal(pub.average, expected, JSON.stringify(ratings));
      assert.equal(stats.average, expected, JSON.stringify(ratings));
      assert.equal(stats.total, ratings.length);
      assert.equal(pub.count, ratings.length);
    }
  });

  test('last7d: 6 dias 23 h conta, 7 dias 1 h não conta', async () => {
    seed(null, 'X', 5, new Date(Date.now() - (6 * 24 + 23) * 3_600_000).toISOString());
    seed(null, 'X', 5, new Date(Date.now() - (7 * 24 + 1) * 3_600_000).toISOString());
    const stats = (await a.call('GET', '/api/admin/stats')).json.reviews;
    assert.equal(stats.total, 2);
    assert.equal(stats.last7d, 1);
  });

  test('DELETE duplo e simultâneo: um 204 e um 404; fotos apagadas do disco', async () => {
    const product = await mkProduct(a, { name: 'Produto P' });
    const r = await postReview({ author: 'Ana', productId: product.id, rating: 5, images: [jpgUrl(), jpgUrl()] });
    assert.equal(r.status, 201, r.text);
    assert.equal(reviewFiles().length, 2);
    const [d1, d2] = await Promise.all([
      a.call('DELETE', `/api/admin/reviews/${r.json.review.id}`),
      a.call('DELETE', `/api/admin/reviews/${r.json.review.id}`),
    ]);
    assert.deepEqual([d1.status, d2.status].sort(), [204, 404]);
    assert.equal(reviewFiles().length, 0);
    assert.equal((await request('GET', r.json.review.images[0].url)).status, 404);
  });

  test('IDs estranhos no DELETE: 404 e nada é apagado', async () => {
    const id = seed(null, 'X', 5, new Date().toISOString());
    for (const bad of ['abc', '0', '-1', '01', '1.5', '1e3', `${id}%20`, '%2e%2e', '..%2f1', '9'.repeat(30), `${id};DROP`, "1'OR'1'='1"]) {
      const r = await a.call('DELETE', `/api/admin/reviews/${bad}`);
      assert.equal(r.status, 404, bad);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 1);
  });

  test('DELETE sem sessão (401), sem CSRF (403) e com Origin forjado (403) não apagam', async () => {
    const id = seed(null, 'X', 5, new Date().toISOString());
    assert.equal((await request('DELETE', `/api/admin/reviews/${id}`, { headers: { Origin: origin } })).status, 401);
    const login = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: PASS }, headers: { Origin: origin } });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const noCsrf = await request('DELETE', `/api/admin/reviews/${id}`, { headers: { Cookie: cookie, Origin: origin } });
    assert.equal(noCsrf.status, 403);
    const forged = await request('DELETE', `/api/admin/reviews/${id}`, {
      headers: { Cookie: cookie, 'X-CSRF-Token': login.json.csrfToken, Origin: 'http://evil.example' },
    });
    assert.equal(forged.status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 1);
  });
});

describe('QA avaliações: uploads e paginação', () => {
  test('travessia de caminho em /uploads não expõe o banco nem lista a pasta', async () => {
    for (const p of ['/uploads/reviews/', '/uploads/reviews/../../data/jampaleds.db', '/uploads/%2e%2e/%2e%2e/data/jampaleds.db', '/uploads/reviews/..%5c..%5cdata%5cjampaleds.db']) {
      const r = await request('GET', p);
      assert.equal(r.status, 404, p);
    }
  });

  test('offset enorme (limite do inteiro seguro) devolve lista vazia; acima disso, 400', async () => {
    seed(null, 'X', 5, new Date().toISOString());
    const ok = await request('GET', '/api/reviews?offset=9007199254740991');
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.reviews, []);
    assert.equal(ok.json.hasMore, false);
    assert.equal((await request('GET', '/api/reviews?offset=99999999999999999999')).status, 400);
  });
});

describe('QA avaliações: documentação coerente com o contrato', () => {
  // BUG (documentação): o contrato diz que window.JAMPA_CONFIG.reviews deixa de existir,
  // mas o README ainda ensina a preencher `reviews` em public/js/config.js.
  test('README não manda mais preencher JAMPA_CONFIG.reviews', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    assert.doesNotMatch(readme, /- `reviews`: lista de avaliações/);
    assert.doesNotMatch(readme, /Reunir avaliações de clientes reais\./);
  });

  // BUG (documentação): o guia do painel não explica a nova tela Avaliações (excluir avaliação).
  test('docs/ADMIN.md documenta a tela Avaliações e a exclusão', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'docs', 'ADMIN.md'), 'utf8');
    assert.match(doc, /#\/avaliacoes|tela de Avalia|## .*Avalia/i);
  });
});
