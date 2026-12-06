// Testes extras de QA (bordas e bugs achados na revisão exploratória).
// Entram no `npm test` (glob tests/*.test.mjs). Usam banco em memória, uploads numa pasta
// temporária e porta aleatória (listen(0)): não tocam no banco real nem no servidor da porta 3000.
// Os grupos "BUG:" cobrem os bugs achados na revisão (já corrigidos) e servem de regressão.
// Os demais grupos documentam comportamento correto já verificado.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, describe, test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.COOKIE_SECURE;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createAppServer } = await import('../server/server.js');
const { openDatabase } = await import('../server/db.js');
const { upsertAdmin } = await import('../server/auth.js');
const { loginLimiter, loginIpLimiter } = await import('../server/routes/auth.js');
const { eventLimiter } = await import('../server/routes/public.js');

const require = createRequire(path.join(process.env.JSDOM_PATH || root, 'x.js'));
const { JSDOM, VirtualConsole } = require('jsdom');
const rd = (f) => fs.readFileSync(path.join(root, 'public', f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ADMIN = 'admin_qa2';
const PASS = 'senha-forte-456';
const PNG_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let db;
let server;
let port;
let uploadsDir;

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-qa2-'));
  db = openDatabase(':memory:');
  await upsertAdmin(db, ADMIN, PASS);
  server = createAppServer({ db, uploadsDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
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
  eventLimiter.clear();
  db.exec('DELETE FROM events; DELETE FROM products; DELETE FROM categories; DELETE FROM sessions;');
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

const mkProduct = async (a, data) => {
  const r = await a.call('POST', '/api/admin/products', data);
  assert.equal(r.status, 201, r.text);
  return r.json;
};

// ---------------------------------------------------------------------------
// Comportamento correto já verificado (regressão)
// ---------------------------------------------------------------------------

describe('eventos: matriz de validação', () => {
  const post = (body, headers = { 'Content-Type': 'application/json' }) =>
    request('POST', '/api/events', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });

  test('aceita contexto ausente/nulo e productId nulo; rejeita caixa errada, array, string e float', async () => {
    assert.equal((await post({ type: 'whatsapp_click' })).status, 204);
    assert.equal((await post({ type: 'whatsapp_click', context: null, productId: null })).status, 204);
    for (const bad of [
      { type: 'whatsapp_click', context: 'HERO' },
      { type: 'whatsapp_click', context: ['hero'] },
      { type: 'whatsapp_click', context: '__proto__' },
      { type: 'whatsapp_click', context: 'constructor' },
      { type: 'whatsapp_click', context: 'hero', productId: '1' },
      { type: 'whatsapp_click', context: 'hero', productId: 1.5 },
      { type: 'whatsapp_click', context: 'hero', productId: 0 },
      { type: 'whatsapp_click', context: 'hero', productId: -3 },
      { type: 'other' },
      {},
    ]) {
      const r = await post(bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.json.error.code, 'VALIDATION');
    }
  });

  test('corpo que não é objeto, vazio ou inválido: 400; sem Content-Type ou text/html: 415; > 4 KB: 413', async () => {
    for (const raw of ['[]', 'null', '"x"', '{bad', '']) assert.equal((await post(raw)).status, 400, raw);
    assert.equal((await post({ type: 'whatsapp_click' }, {})).status, 415);
    assert.equal((await post({ type: 'whatsapp_click' }, { 'Content-Type': 'text/html' })).status, 415);
    const big = await post({ type: 'whatsapp_click', pad: 'x'.repeat(5000) });
    assert.equal(big.status, 413);
  });

  test('Content-Type com charset e em maiúsculas é aceito', async () => {
    assert.equal((await post({ type: 'whatsapp_click', context: 'hero' }, { 'Content-Type': 'text/plain;charset=UTF-8' })).status, 204);
    assert.equal((await post({ type: 'whatsapp_click', context: 'hero' }, { 'Content-Type': 'APPLICATION/JSON; charset=utf-8' })).status, 204);
  });
});

describe('autenticação: cookie e CSRF (bordas)', () => {
  test('cookie com aspas ou entre outros cookies funciona; nome em maiúsculas, duplicado ruim e lixo dão 401', async () => {
    const s = await session();
    const token = s.cookie.split('=')[1];
    const me = (cookie) => request('GET', '/api/auth/me', { headers: { Cookie: cookie } });
    assert.equal((await me(`jl_session="${token}"`)).status, 200);
    assert.equal((await me(`x=1; jl_session=${token}`)).status, 200);
    assert.equal((await me(`JL_SESSION=${token}`)).status, 401);
    assert.equal((await me(`jl_session=bad; jl_session=${token}`)).status, 401);
    assert.equal((await me('jl_session=')).status, 401);
    assert.equal((await me(`jl_session=${'a'.repeat(300)}`)).status, 401);
    assert.equal((await me('jl_session=%E0%A4%A')).status, 401);
  });

  test('CSRF: vazio, repetido e Origin "null" ou de outra porta são recusados', async () => {
    const s = await session();
    const post = (extra) => request('POST', '/api/admin/categories', { json: { name: 'CSRF' }, headers: { Cookie: s.cookie, ...extra } });
    assert.equal((await post({ 'X-CSRF-Token': '' })).status, 403);
    assert.equal((await post({ 'X-CSRF-Token': `${s.csrf}, ${s.csrf}` })).status, 403);
    assert.equal((await post({ 'X-CSRF-Token': s.csrf, Origin: 'null' })).status, 403);
    assert.equal((await post({ 'X-CSRF-Token': s.csrf, Origin: `http://127.0.0.1:${port + 1}` })).status, 403);
    assert.equal((await post({ 'X-CSRF-Token': s.csrf, Origin: `http://127.0.0.1:${port}` })).status, 201);
  });

  test('logout anônimo limpa o cookie (204) mas Origin estranho é 403', async () => {
    const r = await request('POST', '/api/auth/logout');
    assert.equal(r.status, 204);
    assert.match(r.headers['set-cookie'][0], /Max-Age=0/);
    assert.equal((await request('POST', '/api/auth/logout', { headers: { Origin: 'http://evil.example' } })).status, 403);
  });

  test('login com tipos errados (objeto, array, número) é 400 e nunca 500', async () => {
    for (const body of [{ username: { $ne: 1 }, password: 'x' }, { username: ADMIN, password: ['a'] }, { username: 123, password: 'x' }]) {
      const r = await request('POST', '/api/auth/login', { json: body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await request('POST', '/api/auth/login', { json: { username: `${ADMIN}\u0000`, password: PASS } })).status, 401);
  });
});

describe('produtos: preço e campos (bordas)', () => {
  test('priceCents: 0 e 100000000 aceitos; -1, 1.5, "235", true, 100000001, 1e21 recusados; null limpa', async () => {
    const a = await session();
    for (const ok of [0, 100000000, null]) {
      const r = await a.call('POST', '/api/admin/products', { name: `Preço ${ok}`, priceCents: ok });
      assert.equal(r.status, 201, String(ok));
      assert.equal(r.json.priceCents, ok);
    }
    for (const bad of [-1, 1.5, '235', true, 100000001, 1e21]) {
      const r = await a.call('POST', '/api/admin/products', { name: 'Preço ruim', priceCents: bad });
      assert.equal(r.status, 400, String(bad));
      assert.ok(r.json.error.fields.priceCents);
    }
  });

  test('categoryId como string numérica é aceito; inexistente ou 0 é 400; "__proto__" no corpo não polui', async () => {
    const a = await session();
    const cat = (await a.call('POST', '/api/admin/categories', { name: 'Faróis' })).json;
    const p = await mkProduct(a, { name: 'Com cat', categoryId: String(cat.id) });
    assert.equal(p.category.id, cat.id);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'X1', categoryId: 99999 })).status, 400);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'X2', categoryId: 0 })).status, 400);
    const r = await request('PUT', `/api/admin/products/${p.id}`, {
      body: '{"__proto__":{"name":"hack"},"active":true}',
      headers: { Cookie: a.cookie, 'X-CSRF-Token': a.csrf, 'Content-Type': 'application/json' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.name, 'Com cat');
    assert.equal({}.name, undefined);
  });

  test('nome com HTML, aspas, & # + % e emoji é guardado literalmente e devolvido como JSON puro', async () => {
    const a = await session();
    const names = ['<img src=x onerror=alert(1)>', 'Farol "H4" & #1 +50% 😀', "L'amp </script><script>alert(1)</script>"];
    for (const name of names) {
      const p = await mkProduct(a, { name });
      assert.equal(p.name, name);
    }
    const pub = await request('GET', '/api/products');
    assert.match(pub.headers['content-type'], /application\/json/);
    assert.equal(pub.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(pub.json.products.map((p) => p.name).sort(), [...names].sort());
  });

  test('ids: 0, -1, 1.5, abc, 1e3, %31 e gigante são 404', async () => {
    const a = await session();
    for (const id of ['0', '-1', '1.5', 'abc', '1e3', '%31', '99999999999999999999']) {
      for (const [m, p] of [['GET', `/api/admin/products/${id}`], ['PUT', `/api/admin/products/${id}`], ['DELETE', `/api/admin/products/${id}`], ['DELETE', `/api/admin/categories/${id}`]]) {
        const r = await a.call(m, p, m === 'PUT' ? { name: 'zz' } : undefined);
        assert.equal(r.status, 404, `${m} ${p}`);
      }
    }
  });

  test('criação concorrente do mesmo nome gera slugs distintos (sem 500)', async () => {
    const a = await session();
    const rs = await Promise.all([1, 2, 3, 4].map(() => a.call('POST', '/api/admin/products', { name: 'Concorrente' })));
    assert.ok(rs.every((r) => r.status === 201));
    assert.equal(new Set(rs.map((r) => r.json.slug)).size, 4);
  });
});

describe('upload: variações do data URL', () => {
  const du = (buf, mime = 'image/png') => `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
  const files = () => (fs.existsSync(path.join(uploadsDir, 'products')) ? fs.readdirSync(path.join(uploadsDir, 'products')) : []);

  test('MIME do data URL é ignorado (vale o magic byte); sem MIME e com quebras de linha passam; base64url e padding extra não', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Img' });
    const up = (data, alt = 'a') => a.call('POST', `/api/admin/products/${p.id}/image`, { data, alt });
    assert.equal((await up(du(JPG, 'image/png'))).json.image.url.endsWith('.jpg'), true);
    assert.equal((await up(`data:;base64,${JPG.toString('base64')}`)).status, 200);
    assert.equal((await up(`data:image/png;base64,${JPG.toString('base64').replace(/(.{20})/g, '$1\n')}`)).status, 200);
    assert.equal((await up(`data:image/png;base64,${JPG.toString('base64url')}`)).status, 400);
    assert.equal((await up(`data:image/png;base64,${JPG.toString('base64')}=====`)).status, 400);
    assert.equal((await up(JPG.toString('base64'))).status, 400);
    assert.equal(files().length, 1, 'só o último arquivo deve ficar em disco');
  });

  test('SVG, HTML, GIF e RIFF sem WEBP são recusados (415) e nada é gravado', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Img2' });
    const before = files().length;
    for (const buf of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('<html><script>alert(1)</script>'),
      Buffer.from(`GIF89a${'x'.repeat(30)}`),
      Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(30)]),
    ]) {
      for (const mime of ['image/png', 'image/svg+xml']) {
        const r = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: du(buf, mime) });
        assert.equal(r.status, 415);
      }
    }
    assert.equal(files().length, before);
  });

  test('alt com ../ e HTML é guardado como texto; campos extras (filename, ext) são ignorados e o nome é do servidor', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Img3' });
    const r = await a.call('POST', `/api/admin/products/${p.id}/image`, {
      data: PNG_URL, alt: '../../etc/passwd <b>x</b>', filename: '../../x.png', ext: '../x', name: '../../y',
    });
    assert.equal(r.status, 200);
    assert.match(r.json.image.url, new RegExp(`^/uploads/products/${p.id}-[0-9a-f]{8}\\.png$`));
    assert.equal(r.json.image.alt, '../../etc/passwd <b>x</b>');
    assert.equal(r.json.name, 'Img3');
  });
});

describe('estáticos: bordas extras', () => {
  test('caminhos esquisitos nunca expõem arquivos fora de public/ nem dotfiles', async () => {
    const paths = [
      '/.env', '/%2e%2eenv', '/..%5c.env', '/data/jampaleds.db', '/server/server.js', '/package.json', '/%2e%2e/server/server.js',
      '/assets/%2e%2e/%2e%2e/.env', '/uploads/%2e%2e/%2e%2e/server/server.js', '/uploads/.gitkeep', '/assets/.hidden',
      '/index.html%00.png', '/%', '/%zz', '/CON', '/NUL', '/PUBLIC/index.html',
    ];
    for (const p of paths) {
      const r = await request('GET', p);
      assert.equal(r.status, 404, p);
      assert.doesNotMatch(r.text, /scrypt|SESSION_SECRET|ADMIN_PASSWORD|DatabaseSync/, p);
    }
  });

  test('URL absoluta e // no início não fogem de public/', async () => {
    const r = await request('GET', '//evil.example/server/server.js');
    assert.equal(r.status, 404);
  });
});

// ---------------------------------------------------------------------------
// Site (jsdom) sobre dados controlados
// ---------------------------------------------------------------------------

async function loadSite({ fetchImpl, products, url = 'http://localhost:3100/' } = {}) {
  const errors = [];
  const beacons = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(e.message));
  vc.on('error', (m) => errors.push(`error ${m}`));
  vc.on('warn', (m) => errors.push(`warn ${m}`));
  const dom = new JSDOM(rd('index.html'), { runScripts: 'outside-only', url, virtualConsole: vc, pretendToBeVisual: true });
  const w = dom.window;
  w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  w.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  if (fetchImpl) w.fetch = fetchImpl;
  w.navigator.sendBeacon = (u, b) => { beacons.push([u, b]); return true; };
  w.eval(rd('js/config.js'));
  w.eval(products ? `window.JAMPA_PRODUCTS=${JSON.stringify(products)};` : rd('js/products.js'));
  w.eval(rd('js/main.js'));
  await sleep(100);
  return { w, d: w.document, errors, beacons };
}

const jsonResponse = (o, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(o) });
const P = (id, name, cat, extra = {}) => ({
  id, name, slug: String(name), category: cat ? { id: 1, name: cat, slug: cat.toLowerCase() } : null,
  description: null, specs: null, image: null, priceCents: null, featured: false, active: true, sortOrder: 0, ...extra,
});
const namesOf = (d) => [...d.querySelectorAll('.product-name')].map((e) => e.textContent);

describe('site: catálogo, busca, filtros e WhatsApp', () => {
  const catalog = [P(1, 'Farol Água LED', 'Faróis'), P(2, 'Lanterna Moto', 'Lanternas'), P(3, 'Kit Farol Moto', 'Faróis'), P(4, 'Seta Neon', null)];
  const cats = [{ id: 1, name: 'Faróis', slug: 'faróis' }, { id: 2, name: 'Lanternas', slug: 'lanternas' }];
  const okFetch = (u) => jsonResponse(u.includes('categories')
    ? { categories: cats.map((c) => ({ ...c, slug: c.name.toLowerCase() })) }
    : { products: catalog });

  test('busca: acento, caixa, espaços extras, ordem das palavras e substring', async () => {
    const { w, d } = await loadSite({ fetchImpl: okFetch });
    const s = d.querySelector('[data-catalog-search]');
    const q = async (v) => { s.value = v; s.dispatchEvent(new w.Event('input')); await sleep(200); return namesOf(d); };
    assert.deepEqual(await q('  moto  '), ['Lanterna Moto', 'Kit Farol Moto']);
    assert.deepEqual(await q('AGUA farol'), ['Farol Água LED']);
    assert.deepEqual(await q('farol   moto'), ['Kit Farol Moto']);
    assert.deepEqual(await q('faroi'), ['Farol Água LED', 'Kit Farol Moto']);
  });

  test('categoria combina com a busca; item sem categoria some quando há filtro', async () => {
    const { w, d } = await loadSite({ fetchImpl: okFetch });
    const s = d.querySelector('[data-catalog-search]');
    const q = async (v) => { s.value = v; s.dispatchEvent(new w.Event('input')); await sleep(200); return namesOf(d); };
    const chips = d.querySelectorAll('.chip');
    assert.equal(chips.length, 3);
    chips[1].click();
    assert.deepEqual(namesOf(d), ['Farol Água LED', 'Kit Farol Moto']);
    assert.deepEqual(await q('moto'), ['Kit Farol Moto']);
    assert.deepEqual(await q('neon'), []);
    assert.match(d.querySelector('.catalog-state__title').textContent, /Nada encontrado/);
    assert.equal([...chips].map((c) => c.getAttribute('aria-pressed')).join(), 'false,true,false');
  });

  test('"nada encontrado" codifica o termo (& # + % aspas) na mensagem do WhatsApp e não injeta HTML', async () => {
    const { w, d } = await loadSite({ fetchImpl: okFetch });
    const s = d.querySelector('[data-catalog-search]');
    const term = 'a&b #1 "x" 100% + <b>z</b> 😀';
    s.value = term; s.dispatchEvent(new w.Event('input')); await sleep(200);
    const href = d.querySelector('.catalog-state a').href;
    assert.match(href, /^https:\/\/wa\.me\/5583987030318\?text=[^\s&#]*$/);
    assert.ok(decodeURIComponent(href.split('?text=')[1]).includes(`"${term}"`));
    assert.equal(d.querySelector('[data-catalog-results] b'), null);
  });

  test('link do produto codifica nomes com & # + % aspas e emoji, e o beacon leva context=product e o id', async () => {
    const weird = ['Farol "H4" & #1 +50% 😀', "L'amp </script>", 'Kit 100%+&=?'];
    const { d, beacons } = await loadSite({
      fetchImpl: (u) => jsonResponse(u.includes('categories') ? { categories: [] } : { products: weird.map((n, i) => P(i + 7, n, null)) }),
    });
    const links = [...d.querySelectorAll('a.product-cta')];
    assert.equal(links.length, 3);
    links.forEach((a, i) => {
      const [, q] = a.href.split('?text=');
      assert.doesNotMatch(q, /[&#+"' <>]/, 'caracteres reservados precisam estar codificados');
      assert.equal(decodeURIComponent(q), `Olá! Encontrei o produto ${weird[i]} no site da JampaLeds e gostaria de saber mais informações sobre ele.`);
      assert.equal(a.target, '_blank');
      assert.match(a.rel, /noopener/);
    });
    links[0].addEventListener('click', (e) => e.preventDefault());
    links[0].click();
    assert.deepEqual(beacons.at(-1), ['/api/events', '{"type":"whatsapp_click","context":"product","productId":7}']);
  });

  test('falhas da API: rede, 500, formato inesperado e itens nulos caem no aviso de catálogo vazio, sem erro de script', async () => {
    for (const f of [
      () => Promise.reject(new Error('x')),
      () => jsonResponse({}, 500),
      () => jsonResponse({ foo: 1 }),
      (u) => jsonResponse(u.includes('categories') ? { categories: [null, {}] } : { products: [null, { name: '' }, 5] }),
    ]) {
      const { d, errors } = await loadSite({ fetchImpl: f });
      assert.ok(d.querySelector('.catalog-state--empty'));
      assert.equal(d.querySelector('[data-catalog-results]').getAttribute('aria-busy'), null);
      assert.deepEqual(errors, []);
    }
  });

  test('com a API fora, usa window.JAMPA_PRODUCTS (ignora itens inválidos, destaque primeiro)', async () => {
    const local = [{ id: 'a', name: 'Local A', category: 'Faróis' }, { id: 'b', name: 'Local B', category: 'Faróis', featured: true }, { name: '' }, null];
    const { d, errors } = await loadSite({ fetchImpl: () => Promise.reject(new Error('x')), products: local });
    assert.deepEqual(namesOf(d), ['Local B', 'Local A']);
    assert.ok(d.querySelector('.product-feature'));
    assert.deepEqual(errors, []);
  });

  test('imagem quebrada vira placeholder (card e estrada do "Sobre")', async () => {
    const { w, d } = await loadSite({
      fetchImpl: (u) => jsonResponse(u.includes('categories') ? { categories: [] } : { products: [P(1, 'Com Foto', 'X', { image: { url: '/uploads/products/x.png', alt: '' } })] }),
    });
    const img = d.querySelector('.product-media img');
    assert.equal(img.alt, 'Com Foto', 'alt vazio cai no nome do produto');
    img.dispatchEvent(new w.Event('error'));
    assert.ok(d.querySelector('.product-placeholder'));
    d.querySelector('.about-road__item img').dispatchEvent(new w.Event('error'));
    assert.equal(d.querySelector('.about-road__ph').textContent, 'CF');
  });

  test('menu mobile: abre com foco no 1º link, link fecha, Esc fecha e devolve o foco', async () => {
    const { w, d } = await loadSite();
    const tg = d.querySelector('[data-nav-toggle]');
    tg.click();
    assert.equal(tg.getAttribute('aria-expanded'), 'true');
    assert.equal(d.activeElement.getAttribute('href'), '#catalogo');
    d.querySelector('[data-nav] a[href="#faq"]').click();
    assert.equal(tg.getAttribute('aria-expanded'), 'false');
    assert.equal(d.body.classList.contains('menu-open'), false);
    tg.click();
    d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(tg.getAttribute('aria-expanded'), 'false');
    assert.equal(d.activeElement, tg);
  });

  test('HTML: ids únicos, inputs com label, aria-* apontando para ids existentes, links _blank com noopener', async () => {
    const { d } = await loadSite();
    const ids = {};
    d.querySelectorAll('[id]').forEach((e) => { ids[e.id] = (ids[e.id] || 0) + 1; });
    assert.deepEqual(Object.entries(ids).filter(([, n]) => n > 1), []);
    const unlabeled = [...d.querySelectorAll('input,select,textarea')].filter(
      (i) => !(i.id && d.querySelector(`label[for="${i.id}"]`)) && !i.closest('label') && !i.getAttribute('aria-label'),
    );
    assert.equal(unlabeled.length, 0);
    for (const attr of ['aria-controls', 'aria-labelledby', 'aria-describedby']) {
      const missing = [...d.querySelectorAll(`[${attr}]`)].filter((e) => e.getAttribute(attr).split(/\s+/).some((i) => !d.getElementById(i)));
      assert.equal(missing.length, 0, attr);
    }
    assert.equal([...d.querySelectorAll('a[target=_blank]')].filter((a) => !/noopener/.test(a.rel)).length, 0);
  });
});

// ---------------------------------------------------------------------------
// BUGS CONFIRMADOS: estes testes FALHAM até a correção
// ---------------------------------------------------------------------------

describe('BUG: servidor', () => {
  test('[média] byte NUL no nome/descrição não pode ser truncado em silêncio (esperado: 400 ou valor intacto)', async () => {
    const a = await session();
    const r = await a.call('POST', '/api/admin/products', { name: 'a\u0000b', description: 'x\u0000y' });
    if (r.status === 201) {
      assert.equal(r.json.name, 'a\u0000b', 'nome foi truncado em "a" e passou na validação de 2 caracteres');
      assert.equal(r.json.description, 'x\u0000y');
    } else {
      assert.equal(r.status, 400);
    }
  });

  test('[baixa] nome só com caracteres invisíveis (U+200B) deve ser recusado', async () => {
    const a = await session();
    const r = await a.call('POST', '/api/admin/products', { name: '​​' });
    assert.equal(r.status, 400, 'produto invisível criado (slug "item")');
  });

  test('[baixa] renomear o produto atualiza o alt padrão da imagem (que era o nome antigo)', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Alt A' });
    const up = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL });
    assert.equal(up.json.image.alt, 'Alt A');
    const r = await a.call('PUT', `/api/admin/products/${p.id}`, { name: 'Alt B' });
    assert.equal(r.json.image.alt, 'Alt B', 'alt continua "Alt A" depois do rename');
  });

  test('[baixa] /api/categories público não conta produtos inativos em productCount', async () => {
    const a = await session();
    const cat = (await a.call('POST', '/api/admin/categories', { name: 'Faróis' })).json;
    await mkProduct(a, { name: 'Ativo', categoryId: cat.id });
    await mkProduct(a, { name: 'Escondido', categoryId: cat.id, active: false });
    const r = await request('GET', '/api/categories');
    assert.equal(r.json.categories[0].productCount, 1, 'vaza a existência de produto inativo');
  });

  test('[baixa] ordenação por nome em pt-BR, igual ao painel (localeCompare pt-BR)', async () => {
    const a = await session();
    for (const name of ['Zebra LED', 'Água LED', 'bola LED', 'Écran LED', 'Alfa LED']) await mkProduct(a, { name, sortOrder: 5 });
    const r = await request('GET', '/api/products');
    assert.deepEqual(r.json.products.map((p) => p.name), ['Água LED', 'Alfa LED', 'bola LED', 'Écran LED', 'Zebra LED']);
  });

  test('[baixa] categorias que só diferem por acento/caixa ("Faróis" x "FARÓIS") são duplicadas: esperado 409', async () => {
    const a = await session();
    assert.equal((await a.call('POST', '/api/admin/categories', { name: 'Faróis' })).status, 201);
    const r = await a.call('POST', '/api/admin/categories', { name: 'FARÓIS' });
    assert.equal(r.status, 409, 'lower() do SQLite só dobra ASCII; criou categoria de slug "farois-2"');
  });

  test('[baixa] busca por aspas/colchete/barra não casa com o JSON bruto das specs', async () => {
    const a = await session();
    await mkProduct(a, { name: 'Com specs', specs: ['12V', '6000K'] });
    for (const q of ['"', '[', '","', '\\']) {
      const r = await request('GET', `/api/products?q=${encodeURIComponent(q)}`);
      assert.equal(r.json.products.length, 0, `q=${q} casou com a serialização JSON das specs`);
    }
  });

  test('[baixa] método errado em rota existente deve ser 405 com Allow (hoje 404)', async () => {
    const r = await request('POST', '/api/products');
    assert.equal(r.status, 405);
    assert.ok(r.headers.allow);
  });

  test('[baixa] id com zeros à esquerda ("01") não deve resolver para o produto 1', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Id canônico' });
    const r = await a.call('GET', `/api/admin/products/0${p.id}`);
    assert.equal(r.status, 404);
  });

  test('[baixa] /index.html::$DATA (stream alternativo NTFS no Windows) não deve ser servido', async () => {
    const r = await request('GET', '/index.html::$DATA');
    assert.equal(r.status, 404);
  });
});

describe('BUG: site público', () => {
  test('[baixa] se só /api/categories falhar, os produtos já carregados não podem ser descartados', async () => {
    const { d } = await loadSite({
      fetchImpl: (u) => (u.includes('categories') ? jsonResponse({}, 500) : jsonResponse({ products: [P(1, 'Farol A', 'Faróis'), P(2, 'Farol B', 'Faróis')] })),
    });
    assert.deepEqual(namesOf(d), ['Farol A', 'Farol B'], 'catálogo inteiro some por falha em endpoint auxiliar');
  });
});

describe('BUG: painel admin (jsdom)', () => {
  async function loadAdmin() {
    const base = `http://127.0.0.1:${port}`;
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(e.message));
    const dom = new JSDOM(rd('admin/index.html'), { runScripts: 'outside-only', url: `${base}/admin/`, virtualConsole: vc, pretendToBeVisual: true });
    const w = dom.window;
    let cookie = '';
    w.fetch = async (u, o = {}) => {
      const url = new URL(u, base);
      const headers = { ...(o.headers || {}), Origin: base };
      if (cookie) headers.Cookie = cookie;
      const r = await fetch(url, { method: o.method, headers, body: o.body });
      const sc = r.headers.get('set-cookie');
      if (sc) cookie = sc.startsWith('jl_session=;') ? '' : sc.split(';')[0];
      return r;
    };
    const proto = w.HTMLDialogElement.prototype;
    if (!proto.showModal) {
      proto.showModal = function () { this.setAttribute('open', ''); };
      proto.close = function () { this.removeAttribute('open'); this.dispatchEvent(new w.Event('close')); };
    }
    w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
    w.scrollTo = () => {};
    w.eval(rd('admin/admin.js'));
    await sleep(300);
    const d = w.document;
    d.getElementById('login-username').value = ADMIN;
    d.getElementById('login-password').value = PASS;
    d.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await sleep(600);
    return { w, d, errors };
  }

  test('[baixa] hash com nome de propriedade de Object (#/constructor, #/__proto__) cai no painel, sem exceção', async () => {
    const { w, d, errors } = await loadAdmin();
    assert.equal(d.getElementById('app').hidden, false, 'login deveria ter funcionado');
    for (const hash of ['#/constructor', '#/__proto__', '#/toString', '#/hasOwnProperty']) {
      w.location.hash = hash;
      await sleep(400);
      const shown = [...d.querySelectorAll('[data-view]')].filter((v) => !v.hidden).map((v) => v.dataset.view);
      assert.deepEqual(shown, ['painel'], `${hash}: nenhuma tela visível (página em branco)`);
      assert.doesNotMatch(d.title, /function|object/i, `${hash}: título quebrado "${d.title}"`);
    }
    assert.deepEqual(errors, [], 'exceção não tratada no hashchange');
  });
});

describe('painel admin (jsdom): comportamento correto verificado', () => {
  test('envio triplo do formulário de produto cria só 1 produto; preços inválidos não são enviados', async () => {
    // Reaproveita a harness do grupo acima via importação local mínima.
    const base = `http://127.0.0.1:${port}`;
    const vc = new VirtualConsole();
    const dom = new JSDOM(rd('admin/index.html'), { runScripts: 'outside-only', url: `${base}/admin/`, virtualConsole: vc, pretendToBeVisual: true });
    const w = dom.window;
    const posts = [];
    let cookie = '';
    w.fetch = async (u, o = {}) => {
      const url = new URL(u, base);
      if ((o.method || 'GET') === 'POST' && url.pathname === '/api/admin/products') posts.push(o.body);
      const headers = { ...(o.headers || {}), Origin: base };
      if (cookie) headers.Cookie = cookie;
      const r = await fetch(url, { method: o.method, headers, body: o.body });
      const sc = r.headers.get('set-cookie');
      if (sc) cookie = sc.startsWith('jl_session=;') ? '' : sc.split(';')[0];
      return r;
    };
    const proto = w.HTMLDialogElement.prototype;
    if (!proto.showModal) {
      proto.showModal = function () { this.setAttribute('open', ''); };
      proto.close = function () { this.removeAttribute('open'); this.dispatchEvent(new w.Event('close')); };
    }
    w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
    w.scrollTo = () => {};
    w.eval(rd('admin/admin.js'));
    await sleep(300);
    const d = w.document;
    d.getElementById('login-username').value = ADMIN;
    d.getElementById('login-password').value = PASS;
    d.getElementById('login-form').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await sleep(600);
    w.location.hash = '#/produtos';
    await sleep(500);
    const form = d.getElementById('product-form');
    d.getElementById('product-new').click();
    d.getElementById('pf-name').value = 'Duplo clique';
    for (let i = 0; i < 3; i++) form.dispatchEvent(new w.Event('submit', { cancelable: true }));
    await sleep(700);
    assert.equal(posts.length, 1);

    const tryPrice = async (value) => {
      d.getElementById('product-new').click();
      d.getElementById('pf-name').value = `Preço ${value}`;
      d.getElementById('pf-price').value = value;
      const n = posts.length;
      form.dispatchEvent(new w.Event('submit', { cancelable: true }));
      await sleep(300);
      return posts.length > n ? JSON.parse(posts.at(-1)).priceCents : 'bloqueado';
    };
    assert.equal(await tryPrice('235'), 23500);
    assert.equal(await tryPrice('235,00'), 23500);
    assert.equal(await tryPrice('1.234,50'), 123450);
    assert.equal(await tryPrice('R$ 10'), 1000);
    assert.equal(await tryPrice('-5'), 'bloqueado');
    assert.equal(await tryPrice('abc'), 'bloqueado');
    assert.equal(await tryPrice('1,234'), 'bloqueado');
    assert.equal(await tryPrice('1e3'), 'bloqueado');
    assert.equal(await tryPrice('10000000,01'), 'bloqueado');
    d.getElementById('product-dialog').close();
  });
});
