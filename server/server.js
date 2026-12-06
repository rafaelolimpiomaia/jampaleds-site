// Servidor HTTP da JampaLeds: API JSON em /api e arquivos estáticos de public/.
import http from 'node:http';
import path from 'node:path';
import { ensureAdminFromEnv, startSessionCleanup } from './auth.js';
import { getPort, getUploadsDir } from './config.js';
import { closeDb, getDb, pruneOldEvents } from './db.js';
import { HttpError, Router, applySecurityHeaders, discardBody, sendError } from './http-utils.js';
import { ensureUploadDirs } from './images.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerCartRoutes } from './routes/carts.js';
import { registerReviewRoutes } from './routes/reviews.js';
import { renderCartPage } from './cart-page.js';
import { serveStatic } from './static.js';

const router = new Router();
registerPublicRoutes(router);
registerReviewRoutes(router);
registerCartRoutes(router);
registerAuthRoutes(router);
registerAdminRoutes(router);

const logRequests = process.env.NODE_ENV !== 'test';

/** Cria o servidor (sem escutar). `db` e `uploadsDir` permitem isolar banco e uploads nos testes. */
export function createAppServer({ db = getDb(), uploadsDir = getUploadsDir() } = {}) {
  uploadsDir = path.resolve(uploadsDir);
  ensureUploadDirs(uploadsDir);
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    applySecurityHeaders(res);
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      url = new URL('/', 'http://localhost');
    }
    if (logRequests) {
      // Registra só método, caminho e status: nunca corpo, query, cookies ou cabeçalhos.
      res.on('finish', () => console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`));
    }

    try {
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const match = router.match(req.method === 'HEAD' ? 'GET' : req.method, url.pathname);
        if (!match) {
          const allowed = router.allowedMethods(url.pathname);
          if (allowed.length) {
            throw new HttpError('METHOD_NOT_ALLOWED', 'Método não permitido nesta rota.', { headers: { Allow: allowed.join(', ') } });
          }
          throw new HttpError('NOT_FOUND', 'Rota não encontrada.');
        }
        await match.handler(req, res, { db, url, uploadsDir, params: match.params });
      } else if (/^\/carrinho\/[^/]+\/?$/.test(url.pathname)) {
        renderCartPage(req, res, { db, ref: url.pathname.split('/')[2] });
      } else {
        serveStatic(req, res, url.pathname, { uploadsDir });
      }
    } catch (err) {
      const httpErr = err instanceof HttpError ? err : null;
      if (!httpErr) console.error(`Erro interno em ${req.method} ${url.pathname}:`, err?.stack || err);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // Corpo não lido (ou lido só em parte): drena até 1 MB; acima disso, fecha a conexão após responder.
      if (!req.complete) discardBody(req, res);
      sendError(res, httpErr || new HttpError('INTERNAL', 'Erro interno do servidor. Tente novamente.'));
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  pruneOldEvents(db);
  const stopCleanup = startSessionCleanup(db);
  server.on('close', stopCleanup);
  return server;
}

export async function start() {
  const db = getDb();
  if (await ensureAdminFromEnv(db)) console.log(`Admin inicial "${process.env.ADMIN_USERNAME}" criado.`);
  const server = createAppServer({ db });
  const port = getPort();
  server.listen(port, () => console.log(`JampaLeds rodando em http://localhost:${server.address().port}`));
  // Encerramento gracioso: para de aceitar conexões, fecha as ociosas e espera até 5 s
  // pelas requisições em andamento. Um segundo sinal força a saída.
  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) {
      console.log(`${signal} recebido de novo; saindo imediatamente.`);
      process.exit(1);
    }
    stopping = true;
    console.log(`${signal} recebido; encerrando...`);
    const force = setTimeout(() => server.closeAllConnections(), 5000);
    force.unref();
    server.close(() => {
      clearTimeout(force);
      closeDb();
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

if (import.meta.main) {
  start().catch((err) => {
    console.error('Falha ao iniciar o servidor:', err.message);
    process.exit(1);
  });
}
