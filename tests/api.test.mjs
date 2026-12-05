// Testes de contrato da API e do site público, com o servidor real em porta efêmera e banco em memória.
// Uploads vão para um diretório temporário (uploadsDir), removido no fim.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

process.env.NODE_ENV = 'test';
delete process.env.COOKIE_SECURE;

const { createAppServer } = await import('../server/server.js');
const { openDatabase } = await import('../server/db.js');
const { upsertAdmin } = await import('../server/auth.js');
const { loginLimiter, loginIpLimiter } = await import('../server/routes/auth.js');
const { eventLimiter } = await import('../server/routes/public.js');
const { PUBLIC_DIR } = await import('../server/config.js');

const ADMIN = 'admin_qa';
const PASS = 'senha-forte-123';
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_URL = `data:image/png;base64,${PNG_B64}`;

let db;
let server;
let port;
let uploadsDir;

const listUploads = () => {
  const d = path.join(uploadsDir, 'products');
  return fs.existsSync(d) ? fs.readdirSync(d) : [];
};

before(async () => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jl-uploads-'));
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

/** Requisição HTTP crua (permite Origin e caminhos sem normalização). */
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
        const raw = Buffer.concat(chunks);
        const text = raw.toString('utf8');
        let parsed = null;
        if ((res.headers['content-type'] || '').includes('json')) {
          try { parsed = JSON.parse(text); } catch { /* ignora */ }
        }
        resolve({ status: res.statusCode, headers: res.headers, raw, text, json: parsed });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function login(username = ADMIN, password = PASS) {
  const r = await request('POST', '/api/auth/login', { json: { username, password } });
  assert.equal(r.status, 200, r.text);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  return { cookie, csrf: r.json.csrfToken, res: r };
}

async function session() {
  const s = await login();
  const call = (method, p, json, extra = {}) =>
    request(method, p, {
      json,
      headers: { Cookie: s.cookie, ...(method === 'GET' ? {} : { 'X-CSRF-Token': s.csrf }), ...extra },
    });
  return { ...s, call };
}

/**
 * Corpo acima do limite: o servidor responde 413 com Connection: close sem ler o resto do corpo, e no
 * Windows o cliente pode receber ECONNRESET antes de ler a resposta. Aceita 413 ou reset da conexão
 * (reset = servidor recusou o corpo); qualquer outro status falha.
 */
async function expectRejectedTooLarge(fn) {
  try {
    const r = await fn();
    assert.equal(r.status, 413);
    assert.equal(r.json.error.code, 'PAYLOAD_TOO_LARGE');
  } catch (err) {
    if (!['ECONNRESET', 'EPIPE'].includes(err?.code)) throw err;
  }
}

const mkCategory = async (a, name) => (await a.call('POST', '/api/admin/categories', { name, sortOrder: 0 })).json;
const mkProduct = async (a, data) => {
  const r = await a.call('POST', '/api/admin/products', data);
  assert.equal(r.status, 201, r.text);
  return r.json;
};

describe('saúde e cabeçalhos', () => {
  test('GET /api/health', async () => {
    const r = await request('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
  });

  test('cabeçalhos de segurança e CSP em API, estático e 404', async () => {
    for (const p of ['/api/health', '/', '/nao-existe', '/api/nao-existe']) {
      const r = await request('GET', p);
      assert.equal(r.headers['x-content-type-options'], 'nosniff', p);
      assert.equal(r.headers['x-frame-options'], 'DENY', p);
      assert.equal(r.headers['referrer-policy'], 'strict-origin-when-cross-origin', p);
      const csp = r.headers['content-security-policy'];
      assert.ok(csp, p);
      for (const part of ["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self' https://wa.me"]) {
        assert.ok(csp.includes(part), `${p}: CSP sem ${part}`);
      }
      assert.ok(!csp.includes('unsafe-inline'), p);
    }
  });

  test('rota de API desconhecida devolve 404 JSON', async () => {
    const r = await request('GET', '/api/nada');
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'NOT_FOUND');
  });
});

describe('autenticação', () => {
  test('login com JSON válido: 200, user, csrfToken e cookie seguro', async () => {
    const { res } = await login();
    assert.equal(res.json.user.username, ADMIN);
    assert.ok(res.json.csrfToken.length >= 20);
    const cookie = res.headers['set-cookie'][0];
    assert.match(cookie, /^jl_session=[A-Za-z0-9_-]{40,}/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Secure/);
    assert.doesNotMatch(res.text, /scrypt|password_hash/);
  });

  test('login com senha errada e usuário inexistente: 401 com mesma mensagem', async () => {
    const a = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: 'errada-123' } });
    const b = await request('POST', '/api/auth/login', { json: { username: 'ninguem', password: 'errada-123' } });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.json.error.code, 'UNAUTHORIZED');
    assert.equal(a.json.error.message, b.json.error.message);
    assert.equal(a.headers['set-cookie'], undefined);
  });

  test('login sem campos: 400 com fields', async () => {
    const r = await request('POST', '/api/auth/login', { json: {} });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.username && r.json.error.fields.password);
  });

  test('login exige Content-Type JSON (415) e rejeita Origin estranho (403)', async () => {
    const r1 = await request('POST', '/api/auth/login', { body: 'username=a&password=b', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r1.status, 415);
    const r2 = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: PASS }, headers: { Origin: 'http://evil.example' } });
    assert.equal(r2.status, 403);
  });

  test('6ª tentativa errada recebe 429 com Retry-After; outro usuário não é afetado', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await request('POST', '/api/auth/login', { json: { username: 'alvo_rl', password: 'x'.repeat(9) } });
      assert.equal(r.status, 401, `tentativa ${i + 1}`);
    }
    const r6 = await request('POST', '/api/auth/login', { json: { username: 'alvo_rl', password: 'x'.repeat(9) } });
    assert.equal(r6.status, 429);
    assert.equal(r6.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(r6.headers['retry-after']) > 0);
    const ok = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: PASS } });
    assert.equal(ok.status, 200);
  });

  test('10 logins simultâneos com senha errada: no máximo 5 recebem 401, o resto 429', async () => {
    const rs = await Promise.all(Array.from({ length: 10 }, () =>
      request('POST', '/api/auth/login', { json: { username: 'alvo_conc', password: 'errada-123' } })));
    const c401 = rs.filter((r) => r.status === 401).length;
    const c429 = rs.filter((r) => r.status === 429).length;
    assert.ok(c401 <= 5, `401: ${c401}`);
    assert.equal(c401 + c429, 10, rs.map((r) => r.status).join(','));
    assert.ok(c429 >= 5);
  });

  test('limite por IP: 30 tentativas com usuários diferentes, a seguinte recebe 429 (até com senha certa)', async () => {
    for (let i = 0; i < 30; i++) {
      const r = await request('POST', '/api/auth/login', { json: { username: `user_${i}`, password: 'errada-123' } });
      assert.equal(r.status, 401, `tentativa ${i + 1}`);
    }
    const r = await request('POST', '/api/auth/login', { json: { username: 'user_novo', password: 'errada-123' } });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers['retry-after']) > 0);
    const good = await request('POST', '/api/auth/login', { json: { username: ADMIN, password: PASS } });
    assert.equal(good.status, 429);
  });

  test('login com sucesso não consome o limite por IP', async () => {
    for (let i = 0; i < 35; i++) await login();
  });

  test('me: 401 sem sessão, 200 com sessão', async () => {
    const anon = await request('GET', '/api/auth/me');
    assert.equal(anon.status, 401);
    const s = await login();
    const me = await request('GET', '/api/auth/me', { headers: { Cookie: s.cookie } });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.username, ADMIN);
    assert.equal(me.json.csrfToken, s.csrf);
  });

  test('sessão é guardada como hash (token do cookie não está no banco)', async () => {
    const s = await login();
    const token = s.cookie.split('=')[1];
    const rows = db.prepare('SELECT id_hash FROM sessions').all();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].id_hash, token);
  });

  test('logout: sem CSRF 403, com CSRF 204 e sessão invalidada', async () => {
    const s = await login();
    const bad = await request('POST', '/api/auth/logout', { headers: { Cookie: s.cookie } });
    assert.equal(bad.status, 403);
    const still = await request('GET', '/api/auth/me', { headers: { Cookie: s.cookie } });
    assert.equal(still.status, 200);
    const out = await request('POST', '/api/auth/logout', { headers: { Cookie: s.cookie, 'X-CSRF-Token': s.csrf } });
    assert.equal(out.status, 204);
    assert.match(out.headers['set-cookie'][0], /Max-Age=0/);
    const after = await request('GET', '/api/auth/me', { headers: { Cookie: s.cookie } });
    assert.equal(after.status, 401);
  });

  test('sessão expirada: 401 e linha removida', async () => {
    const s = await login();
    db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
    const me = await request('GET', '/api/auth/me', { headers: { Cookie: s.cookie } });
    assert.equal(me.status, 401);
    const adm = await request('GET', '/api/admin/stats', { headers: { Cookie: s.cookie } });
    assert.equal(adm.status, 401);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  });

  test('cookie forjado/lixo: 401', async () => {
    const r = await request('GET', '/api/auth/me', { headers: { Cookie: 'jl_session=abc' } });
    assert.equal(r.status, 401);
  });
});

describe('proteção do painel (sessão, CSRF, Origin)', () => {
  test('rotas admin sem sessão: 401', async () => {
    for (const [m, p] of [['GET', '/api/admin/stats'], ['GET', '/api/admin/products'], ['GET', '/api/admin/categories'], ['POST', '/api/admin/products'], ['DELETE', '/api/admin/products/1']]) {
      const r = await request(m, p, m === 'POST' ? { json: { name: 'x' } } : {});
      assert.equal(r.status, 401, `${m} ${p}`);
    }
  });

  test('mutação sem CSRF ou com CSRF errado: 403 e nada é criado', async () => {
    const s = await login();
    const r1 = await request('POST', '/api/admin/categories', { json: { name: 'Sem CSRF' }, headers: { Cookie: s.cookie } });
    assert.equal(r1.status, 403);
    assert.equal(r1.json.error.code, 'FORBIDDEN');
    const r2 = await request('POST', '/api/admin/categories', { json: { name: 'CSRF errado' }, headers: { Cookie: s.cookie, 'X-CSRF-Token': 'x'.repeat(s.csrf.length) } });
    assert.equal(r2.status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM categories').get().n, 0);
  });

  test('Origin estranho em mutação: 403; Origin igual ao host: ok', async () => {
    const a = await session();
    const evil = await a.call('POST', '/api/admin/categories', { name: 'Evil' }, { Origin: 'http://evil.example' });
    assert.equal(evil.status, 403);
    const bad = await a.call('POST', '/api/admin/categories', { name: 'Evil' }, { Origin: 'not a url' });
    assert.equal(bad.status, 403);
    const good = await a.call('POST', '/api/admin/categories', { name: 'Boa' }, { Origin: `http://127.0.0.1:${port}` });
    assert.equal(good.status, 201);
  });

  test('GET admin não exige CSRF', async () => {
    const s = await login();
    const r = await request('GET', '/api/admin/stats', { headers: { Cookie: s.cookie } });
    assert.equal(r.status, 200);
  });

  test('corpo JSON acima de 100 KB: 413', async () => {
    const a = await session();
    await expectRejectedTooLarge(() => a.call('POST', '/api/admin/categories', { name: 'A', pad: 'x'.repeat(110 * 1024) }));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM categories').get().n, 0);
  });

  test('JSON inválido 400 e Content-Type errado 415', async () => {
    const a = await session();
    const r = await request('POST', '/api/admin/categories', { body: '{oops', headers: { Cookie: a.cookie, 'X-CSRF-Token': a.csrf, 'Content-Type': 'application/json' } });
    assert.equal(r.status, 400);
    const r2 = await request('POST', '/api/admin/categories', { body: 'name=x', headers: { Cookie: a.cookie, 'X-CSRF-Token': a.csrf, 'Content-Type': 'text/plain' } });
    assert.equal(r2.status, 415);
  });
});

describe('categorias', () => {
  test('CRUD completo com slug e contagens', async () => {
    const a = await session();
    const c = await a.call('POST', '/api/admin/categories', { name: 'Faróis LED', sortOrder: 3 });
    assert.equal(c.status, 201);
    assert.equal(c.json.slug, 'farois-led');
    assert.equal(c.json.sortOrder, 3);
    assert.equal(c.json.productCount, 0);
    const list = await a.call('GET', '/api/admin/categories');
    assert.equal(list.json.categories.length, 1);
    const up = await a.call('PUT', `/api/admin/categories/${c.json.id}`, { name: 'Lanternas' });
    assert.equal(up.status, 200);
    assert.equal(up.json.slug, 'lanternas');
    assert.equal(up.json.sortOrder, 3, 'PUT parcial preserva sortOrder');
    const del = await a.call('DELETE', `/api/admin/categories/${c.json.id}`);
    assert.equal(del.status, 204);
    assert.equal((await a.call('DELETE', `/api/admin/categories/${c.json.id}`)).status, 404);
  });

  test('nome duplicado (inclusive caixa diferente): 409; renomear para o próprio nome ok', async () => {
    const a = await session();
    const c = await mkCategory(a, 'Neon');
    const dup = await a.call('POST', '/api/admin/categories', { name: 'neon' });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'CONFLICT');
    const other = await mkCategory(a, 'Outra');
    const clash = await a.call('PUT', `/api/admin/categories/${other.id}`, { name: 'NEON' });
    assert.equal(clash.status, 409);
    const self = await a.call('PUT', `/api/admin/categories/${c.id}`, { name: 'Neon' });
    assert.equal(self.status, 200);
  });

  test('validação do nome e da ordem', async () => {
    const a = await session();
    const r = await a.call('POST', '/api/admin/categories', { name: 'a', sortOrder: 10000 });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.name);
    assert.ok(r.json.error.fields.sortOrder);
    const r2 = await a.call('POST', '/api/admin/categories', {});
    assert.equal(r2.status, 400);
  });

  test('delete com produtos: 409 e categoria permanece', async () => {
    const a = await session();
    const c = await mkCategory(a, 'Com produtos');
    await mkProduct(a, { name: 'Lâmpada H7', categoryId: c.id });
    const del = await a.call('DELETE', `/api/admin/categories/${c.id}`);
    assert.equal(del.status, 409);
    assert.equal(del.json.error.code, 'CONFLICT');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM categories').get().n, 1);
  });

  test('id inexistente ou malformado: 404', async () => {
    const a = await session();
    assert.equal((await a.call('PUT', '/api/admin/categories/999', { name: 'Zzz' })).status, 404);
    assert.equal((await a.call('DELETE', '/api/admin/categories/abc')).status, 404);
    assert.equal((await a.call('DELETE', '/api/admin/categories/0')).status, 404);
  });
});

describe('produtos', () => {
  test('criação: defaults, formato JSON e slug sem acento', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: '  Lâmpada Super LED H4  ' });
    assert.equal(p.name, 'Lâmpada Super LED H4');
    assert.equal(p.slug, 'lampada-super-led-h4');
    assert.equal(p.category, null);
    assert.equal(p.description, null);
    assert.equal(p.specs, null);
    assert.equal(p.image, null);
    assert.equal(p.featured, false);
    assert.equal(p.active, true);
    assert.equal(p.sortOrder, 0);
    assert.match(p.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);
  });

  test('slug duplicado ganha -2 e -3; renomear para mesmo nome mantém slug', async () => {
    const a = await session();
    const p1 = await mkProduct(a, { name: 'Kit Xenon' });
    const p2 = await mkProduct(a, { name: 'Kit Xenon' });
    const p3 = await mkProduct(a, { name: 'kit xenon' });
    assert.deepEqual([p1.slug, p2.slug, p3.slug], ['kit-xenon', 'kit-xenon-2', 'kit-xenon-3']);
    const up = await a.call('PUT', `/api/admin/products/${p2.id}`, { name: 'Kit Xenon' });
    assert.equal(up.json.slug, 'kit-xenon-2');
  });

  test('validação devolve 400 com fields por campo', async () => {
    const a = await session();
    const r = await a.call('POST', '/api/admin/products', {
      name: 'x',
      categoryId: 9999,
      description: 'd'.repeat(2001),
      specs: 'não é lista',
      featured: 'sim',
      active: 2,
      sortOrder: -1,
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'VALIDATION');
    for (const f of ['name', 'categoryId', 'description', 'specs', 'featured', 'active', 'sortOrder']) {
      assert.ok(r.json.error.fields[f], `campo ${f} ausente em fields`);
    }
    assert.equal(db.prepare('SELECT COUNT(*) n FROM products').get().n, 0);
  });

  test('limites: nome 120 ok / 121 erro; specs 20 ok / 21 erro; spec 160 ok / 161 erro; ordem 9999 ok / 10000 erro', async () => {
    const a = await session();
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'n'.repeat(120) })).status, 201);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'n'.repeat(121) })).status, 400);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'Specs20', specs: Array(20).fill('a') })).status, 201);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'Specs21', specs: Array(21).fill('a') })).status, 400);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'Spec160', specs: ['s'.repeat(160)] })).status, 201);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'Spec161', specs: ['s'.repeat(161)] })).status, 400);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'Ordem', sortOrder: 9999 })).status, 201);
    assert.equal((await a.call('POST', '/api/admin/products', { name: 'Ordem2', sortOrder: 10000 })).status, 400);
  });

  test('specs normalizadas: trim, itens vazios descartados, lista vazia vira null', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Com specs', specs: ['  12V ', '', '   ', '6000K'] });
    assert.deepEqual(p.specs, ['12V', '6000K']);
    const empty = await a.call('PUT', `/api/admin/products/${p.id}`, { specs: ['', '  '] });
    assert.equal(empty.json.specs, null);
    const vazio = await mkProduct(a, { name: 'Desc vazia', description: '   ' });
    assert.equal(vazio.description, null);
  });

  test('PUT parcial altera só o enviado e atualiza updatedAt', async () => {
    const a = await session();
    const c = await mkCategory(a, 'Cat');
    const p = await mkProduct(a, { name: 'Original', categoryId: c.id, description: 'desc', specs: ['a'], featured: true, sortOrder: 5 });
    await new Promise((r) => setTimeout(r, 5));
    const up = await a.call('PUT', `/api/admin/products/${p.id}`, { active: false });
    assert.equal(up.status, 200);
    assert.equal(up.json.active, false);
    assert.equal(up.json.name, 'Original');
    assert.equal(up.json.category.id, c.id);
    assert.equal(up.json.description, 'desc');
    assert.deepEqual(up.json.specs, ['a']);
    assert.equal(up.json.featured, true);
    assert.equal(up.json.sortOrder, 5);
    assert.notEqual(up.json.updatedAt, p.updatedAt);
    const clr = await a.call('PUT', `/api/admin/products/${p.id}`, { categoryId: null, description: null });
    assert.equal(clr.json.category, null);
    assert.equal(clr.json.description, null);
    const inv = await a.call('PUT', `/api/admin/products/${p.id}`, { name: '' });
    assert.equal(inv.status, 400);
    assert.ok(inv.json.error.fields.name);
  });

  test('produto inexistente: 404; GET por id e listagem do painel com filtro de status', async () => {
    const a = await session();
    assert.equal((await a.call('GET', '/api/admin/products/999')).status, 404);
    assert.equal((await a.call('PUT', '/api/admin/products/999', { name: 'Zzz' })).status, 404);
    assert.equal((await a.call('DELETE', '/api/admin/products/999')).status, 404);
    const p = await mkProduct(a, { name: 'Visível' });
    await mkProduct(a, { name: 'Oculto', active: false });
    assert.equal((await a.call('GET', `/api/admin/products/${p.id}`)).json.name, 'Visível');
    assert.equal((await a.call('GET', '/api/admin/products')).json.products.length, 2);
    assert.equal((await a.call('GET', '/api/admin/products?status=inactive')).json.products.length, 1);
    assert.equal((await a.call('GET', '/api/admin/products?status=active')).json.products.length, 1);
    assert.equal((await a.call('GET', '/api/admin/products?status=xx')).status, 400);
  });

  test('delete de produto: 204; eventos permanecem sem vínculo', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Efêmero' });
    await request('POST', '/api/events', { json: { type: 'whatsapp_click', context: 'product', productId: p.id } });
    assert.equal((await a.call('DELETE', `/api/admin/products/${p.id}`)).status, 204);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM products').get().n, 0);
    const ev = db.prepare('SELECT product_id FROM events').all();
    assert.equal(ev.length, 1);
    assert.equal(ev[0].product_id, null);
  });
});

describe('imagens', () => {
  const imgPath = (url) => path.join(uploadsDir, url.replace(/^\/uploads\//, ''));

  test('PNG válido: aceito, nome <id>-<hex8>.png, servido com content-type e cache corretos', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Com foto' });
    const r = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL, alt: 'Foto do produto' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.image.alt, 'Foto do produto');
    assert.match(r.json.image.url, new RegExp(`^/uploads/products/${p.id}-[0-9a-f]{8}\\.png$`));
    assert.ok(fs.existsSync(imgPath(r.json.image.url)));
    const served = await request('GET', r.json.image.url);
    assert.equal(served.status, 200);
    assert.equal(served.headers['content-type'], 'image/png');
    assert.match(served.headers['cache-control'], /max-age=31536000/);
    assert.deepEqual(served.raw, Buffer.from(PNG_B64, 'base64'));
  });

  test('alt vazio usa o nome do produto; alt > 200 é 400', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Nome Alt' });
    const r = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL });
    assert.equal(r.json.image.alt, 'Nome Alt');
    const big = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL, alt: 'a'.repeat(201) });
    assert.equal(big.status, 400);
  });

  test('conteúdo que não é imagem (HTML/SVG/GIF com MIME de imagem): 415 e nada gravado', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Sem foto' });
    const before = listUploads().length;
    for (const payload of ['<html><script>alert(1)</script></html>', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'GIF89a....']) {
      const data = `data:image/png;base64,${Buffer.from(payload).toString('base64')}`;
      const r = await a.call('POST', `/api/admin/products/${p.id}/image`, { data });
      assert.equal(r.status, 415, payload);
      assert.equal(r.json.error.code, 'UNSUPPORTED_MEDIA');
    }
    assert.equal(listUploads().length, before);
    assert.equal(db.prepare('SELECT image_path FROM products WHERE id = ?').get(p.id).image_path, null);
  });

  test('entradas inválidas: sem data, não-dataURL, base64 inválido, vazio: 400', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Inválidas' });
    for (const body of [{}, { data: 'http://x/y.png' }, { data: 'data:image/png;base64,@@@@' }, { data: 'data:image/png;base64,' }]) {
      const r = await a.call('POST', `/api/admin/products/${p.id}/image`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });

  test('imagem decodificada > 4 MB: 413; corpo > 6 MB: 413; exatamente 4 MB passa', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Grande' });
    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mk = (size) => `data:image/png;base64,${Buffer.concat([header, Buffer.alloc(size - header.length)]).toString('base64')}`;
    const before = listUploads().length;
    const over = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: mk(4 * 1024 * 1024 + 1) });
    assert.equal(over.status, 413);
    await expectRejectedTooLarge(() => a.call('POST', `/api/admin/products/${p.id}/image`, { data: mk(5 * 1024 * 1024) }));
    assert.equal(listUploads().length, before);
    const edge = await a.call('POST', `/api/admin/products/${p.id}/image`, { data: mk(4 * 1024 * 1024) });
    assert.equal(edge.status, 200, edge.text);
  });

  test('trocar a imagem apaga o arquivo antigo', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Troca' });
    const first = (await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL })).json.image.url;
    const second = (await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL })).json.image.url;
    assert.notEqual(first, second);
    assert.ok(!fs.existsSync(imgPath(first)), 'arquivo antigo deveria ter sido apagado');
    assert.ok(fs.existsSync(imgPath(second)));
    assert.equal((await request('GET', first)).status, 404);
  });

  test('PUT imageAlt: sucesso, vazio usa o nome, sem imagem dá 400 fields.imageAlt', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Alt Put' });
    const semImg = await a.call('PUT', `/api/admin/products/${p.id}`, { imageAlt: 'x' });
    assert.equal(semImg.status, 400);
    assert.ok(semImg.json.error.fields.imageAlt);
    await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL, alt: 'Antigo' });
    const ok = await a.call('PUT', `/api/admin/products/${p.id}`, { imageAlt: 'Novo texto' });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.image.alt, 'Novo texto');
    const vazio = await a.call('PUT', `/api/admin/products/${p.id}`, { imageAlt: '  ' });
    assert.equal(vazio.json.image.alt, 'Alt Put');
    const longo = await a.call('PUT', `/api/admin/products/${p.id}`, { imageAlt: 'a'.repeat(201) });
    assert.equal(longo.status, 400);
    assert.ok(longo.json.error.fields.imageAlt);
  });

  test('remover imagem apaga o arquivo e zera image', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Remove' });
    const url = (await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL })).json.image.url;
    const r = await a.call('DELETE', `/api/admin/products/${p.id}/image`);
    assert.equal(r.status, 200);
    assert.equal(r.json.image, null);
    assert.ok(!fs.existsSync(imgPath(url)));
    assert.equal((await a.call('DELETE', `/api/admin/products/${p.id}/image`)).status, 200);
  });

  test('excluir produto apaga o arquivo da imagem', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Apaga tudo' });
    const url = (await a.call('POST', `/api/admin/products/${p.id}/image`, { data: PNG_URL })).json.image.url;
    assert.ok(fs.existsSync(imgPath(url)));
    assert.equal((await a.call('DELETE', `/api/admin/products/${p.id}`)).status, 204);
    assert.ok(!fs.existsSync(imgPath(url)));
  });

  test('upload em produto inexistente: 404; sem CSRF: 403', async () => {
    const a = await session();
    assert.equal((await a.call('POST', '/api/admin/products/999/image', { data: PNG_URL })).status, 404);
    const p = await mkProduct(a, { name: 'CSRF img' });
    const r = await request('POST', `/api/admin/products/${p.id}/image`, { json: { data: PNG_URL }, headers: { Cookie: a.cookie } });
    assert.equal(r.status, 403);
  });
});

describe('API pública', () => {
  async function seed() {
    const a = await session();
    const lamp = await mkCategory(a, 'Lâmpadas');
    const farol = await mkCategory(a, 'Faróis');
    const vazia = await mkCategory(a, 'Só inativos');
    await mkCategory(a, 'Sem produtos');
    const p1 = await mkProduct(a, { name: 'Lâmpada H4 Ultra', categoryId: lamp.id, description: 'Iluminação branca', specs: ['12V', 'Canbus'] });
    const p2 = await mkProduct(a, { name: 'Farol Neblina', categoryId: farol.id, featured: true });
    const p3 = await mkProduct(a, { name: 'Produto Inativo', categoryId: vazia.id, active: false });
    const p4 = await mkProduct(a, { name: 'Sem categoria' });
    return { a, lamp, farol, vazia, p1, p2, p3, p4 };
  }

  test('lista só produtos ativos, destaque primeiro; inativo não vaza', async () => {
    const { p3 } = await seed();
    const r = await request('GET', '/api/products');
    assert.equal(r.status, 200);
    const names = r.json.products.map((p) => p.name);
    assert.equal(names.length, 3);
    assert.ok(!names.includes('Produto Inativo'));
    assert.equal(names[0], 'Farol Neblina');
    assert.ok(!r.text.includes(p3.slug));
  });

  test('busca ignora acentos e caixa, e cobre nome, descrição, specs e categoria', async () => {
    await seed();
    const q = async (t) => (await request('GET', `/api/products?q=${encodeURIComponent(t)}`)).json.products.map((p) => p.name);
    assert.deepEqual(await q('lampada'), ['Lâmpada H4 Ultra']);
    assert.deepEqual(await q('LÂMPADA'), ['Lâmpada H4 Ultra']);
    assert.deepEqual(await q('farol'), ['Farol Neblina']);
    assert.deepEqual(await q('farois'), ['Farol Neblina'], 'categoria "Faróis"');
    assert.deepEqual(await q('iluminacao'), ['Lâmpada H4 Ultra'], 'descrição');
    assert.deepEqual(await q('canbus'), ['Lâmpada H4 Ultra'], 'specs');
    assert.deepEqual(await q('inexistente'), []);
    assert.deepEqual(await q('inativo'), [], 'não acha inativo');
    assert.equal((await q('')).length, 3);
  });

  test('busca trata % _ \\ e aspas como texto literal (sem erro 500)', async () => {
    await seed();
    for (const t of ['%', '_', "'", '"; DROP TABLE products;--', '\\']) {
      const r = await request('GET', `/api/products?q=${encodeURIComponent(t)}`);
      assert.equal(r.status, 200, t);
      assert.equal(r.json.products.length, 0, `"${t}" não deveria casar`);
    }
    assert.equal(db.prepare('SELECT COUNT(*) n FROM products').get().n, 4);
  });

  test('filtro por category (slug); combinação com q; slug inexistente vazio', async () => {
    const { lamp } = await seed();
    const r = await request('GET', `/api/products?category=${lamp.slug}`);
    assert.deepEqual(r.json.products.map((p) => p.name), ['Lâmpada H4 Ultra']);
    assert.equal(r.json.products[0].category.slug, 'lampadas');
    assert.equal((await request('GET', `/api/products?category=${lamp.slug}&q=farol`)).json.products.length, 0);
    assert.equal((await request('GET', '/api/products?category=nao-existe')).json.products.length, 0);
    assert.equal((await request('GET', '/api/products?category=1')).json.products.length, 0, 'id numérico não vale na API pública');
  });

  test('categorias públicas: só com pelo menos um produto ativo', async () => {
    const { a, vazia } = await seed();
    let cats = (await request('GET', '/api/categories')).json.categories;
    assert.deepEqual(cats.map((c) => c.name).sort(), ['Faróis', 'Lâmpadas']);
    const adminCats = (await a.call('GET', '/api/admin/categories')).json.categories;
    assert.equal(adminCats.length, 4);
    assert.equal(adminCats.find((c) => c.id === vazia.id).activeProductCount, 0);
    assert.equal(adminCats.find((c) => c.id === vazia.id).productCount, 1);
    const inativo = db.prepare("SELECT id FROM products WHERE name = 'Produto Inativo'").get();
    await a.call('PUT', `/api/admin/products/${inativo.id}`, { active: true });
    cats = (await request('GET', '/api/categories')).json.categories;
    assert.equal(cats.length, 3);
  });

  test('banco vazio: listas vazias', async () => {
    assert.deepEqual((await request('GET', '/api/products')).json, { products: [] });
    assert.deepEqual((await request('GET', '/api/categories')).json, { categories: [] });
  });
});

describe('eventos e estatísticas', () => {
  test('evento JSON e text/plain (sendBeacon): 204 sem corpo; stats refletem', async () => {
    const a = await session();
    const p = await mkProduct(a, { name: 'Clicado' });
    const r1 = await request('POST', '/api/events', { json: { type: 'whatsapp_click', context: 'hero', productId: null } });
    assert.equal(r1.status, 204);
    assert.equal(r1.raw.length, 0);
    const r2 = await request('POST', '/api/events', { body: JSON.stringify({ type: 'whatsapp_click', context: 'product', productId: p.id }), headers: { 'Content-Type': 'text/plain;charset=UTF-8' } });
    assert.equal(r2.status, 204);
    const s = (await a.call('GET', '/api/admin/stats')).json;
    assert.equal(s.whatsappClicks.last7d, 2);
    assert.equal(s.whatsappClicks.last30d, 2);
    assert.deepEqual(s.whatsappClicks.byContext.map((c) => c.context).sort(), ['hero', 'product']);
    assert.deepEqual(s.whatsappClicks.topProducts, [{ id: p.id, name: 'Clicado', count: 1 }]);
    assert.equal(s.products.total, 1);
    assert.equal(s.products.withoutImage, 1);
    assert.equal(s.recent[0].name, 'Clicado');
  });

  test('tabela events não guarda IP nem dados pessoais', () => {
    const cols = db.prepare("PRAGMA table_info('events')").all().map((c) => c.name);
    assert.deepEqual(cols.sort(), ['context', 'created_at', 'id', 'product_id', 'type']);
  });

  test('evento inválido: 400 com fields; produto inexistente é aceito sem vínculo; form 415', async () => {
    const bad = await request('POST', '/api/events', { json: { type: 'outro', context: 'xx', productId: 'a' } });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.error.fields.type && bad.json.error.fields.context && bad.json.error.fields.productId);
    const ghost = await request('POST', '/api/events', { json: { type: 'whatsapp_click', context: 'footer', productId: 9999 } });
    assert.equal(ghost.status, 204);
    assert.equal(db.prepare('SELECT product_id FROM events').get().product_id, null);
    const wrongType = await request('POST', '/api/events', { body: 'x=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(wrongType.status, 415);
  });

  test('rate limit: 30 por minuto passam, o 31º recebe 429 com Retry-After', async () => {
    const send = () => request('POST', '/api/events', { json: { type: 'whatsapp_click', context: 'hero' } });
    for (let i = 0; i < 30; i++) assert.equal((await send()).status, 204, `evento ${i + 1}`);
    const r = await send();
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(r.headers['retry-after']) > 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM events').get().n, 30);
  });
});

describe('arquivos estáticos e path traversal', () => {
  test('path traversal em várias codificações: 400/404 e nunca expõe arquivos fora de public/', async () => {
    const paths = [
      '/../server/server.js', '/../package.json', '/%2e%2e/package.json', '/%2e%2e/server/config.js',
      '/..%2fpackage.json', '/%2e%2e%2fpackage.json', '/css/../../package.json', '/css/%2e%2e/%2e%2e/package.json',
      '/..%5cpackage.json', '/%2e%2e%5cpackage.json', '/%00', '/index.html%00.png', '/.env', '/%2eenv',
      '/uploads/../../data/jampaleds.db', '/uploads/%2e%2e/%2e%2e/data/jampaleds.db', '/%c0%ae%c0%ae/package.json',
    ];
    for (const p of paths) {
      const r = await request('GET', p);
      assert.ok([400, 404].includes(r.status), `${p} -> ${r.status}`);
      assert.ok(!r.text.includes('"name": "jampaleds"') && !r.text.includes('createAppServer'), `${p} vazou conteúdo`);
    }
  });

  test('método não-GET em estático: 405; HEAD funciona; 404 é texto simples', async () => {
    assert.equal((await request('POST', '/')).status, 405);
    const head = await request('HEAD', '/');
    assert.equal(head.status, 200);
    assert.equal(head.raw.length, 0);
    const nf = await request('GET', '/nao-existe.html');
    assert.equal(nf.status, 404);
    assert.match(nf.headers['content-type'], /text\/plain/);
  });

  test('diretórios não são listados; /admin responde se o painel existir', async () => {
    assert.equal((await request('GET', '/css')).status, 404);
    assert.equal((await request('GET', '/uploads/')).status, 404);
    if (fs.existsSync(path.join(PUBLIC_DIR, 'admin', 'index.html'))) {
      assert.equal((await request('GET', '/admin')).status, 200);
      assert.equal((await request('GET', '/admin/')).status, 200);
    }
  });

  test('ETag: If-None-Match devolve 304', async () => {
    const first = await request('GET', '/');
    const again = await request('GET', '/', { headers: { 'If-None-Match': first.headers.etag } });
    assert.equal(again.status, 304);
  });
});

describe('site público servido pelo servidor real', () => {
  test('/ responde HTML 200 com no-cache; css/js referenciados respondem 200 com MIME certo', async () => {
    const r = await request('GET', '/');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /^text\/html/);
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal((await request('GET', '/index.html')).status, 200);

    const html = r.text;
    const hrefs = [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)].map((m) => /href=["']([^"']+)["']/.exec(m[0])?.[1]);
    const srcs = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1]);
    assert.ok(hrefs.length >= 1, 'deve haver ao menos um CSS');
    assert.ok(srcs.length >= 1, 'deve haver ao menos um script externo');
    for (const ref of [...hrefs, ...srcs]) {
      if (/^https?:\/\//.test(ref)) continue;
      const u = ref.startsWith('/') ? ref : `/${ref}`;
      const a = await request('GET', u);
      assert.equal(a.status, 200, u);
      assert.match(a.headers['content-type'], u.split('?')[0].endsWith('.css') ? /text\/css/ : /text\/javascript/, u);
    }
  });

  test('assets, css e js locais referenciados pelo HTML existem (200)', async () => {
    const html = (await request('GET', '/')).text;
    const refs = new Set([...html.matchAll(/(?:src|href)=["'](\/?(?:assets|css|js)\/[^"'#?]+)/gi)].map((m) => m[1]));
    for (const ref of refs) {
      const u = ref.startsWith('/') ? ref : `/${ref}`;
      assert.equal((await request('GET', u)).status, 200, u);
    }
  });

  test('HTML compatível com a CSP: sem style=, <style>, handlers on*=, javascript:; scripts só com src ou JSON-LD', async () => {
    const html = (await request('GET', '/')).text;
    assert.doesNotMatch(html, /<[^>]+\sstyle\s*=/i, 'atributo style= encontrado');
    assert.doesNotMatch(html, /<style[\s>]/i, '<style> inline encontrado');
    assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/i, 'handler inline on*= encontrado');
    assert.doesNotMatch(html, /href=["']\s*javascript:/i);
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0);
    let jsonLd = 0;
    for (const [, attrs, body] of scripts) {
      if (/\bsrc\s*=/.test(attrs)) {
        assert.equal(body.trim(), '', 'script com src não deve ter corpo');
        continue;
      }
      assert.match(attrs, /type=["']application\/ld\+json["']/i, `script inline executável: ${body.slice(0, 60)}`);
      JSON.parse(body);
      jsonLd++;
    }
    assert.ok(jsonLd >= 1, 'esperava ao menos um JSON-LD');
  });

  test('main.js servido com nosniff e MIME de JavaScript', async () => {
    const main = await request('GET', '/js/main.js');
    assert.equal(main.status, 200);
    assert.match(main.headers['content-type'], /text\/javascript/);
    assert.equal(main.headers['x-content-type-options'], 'nosniff');
  });
});
