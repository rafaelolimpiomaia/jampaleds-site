# JampaLeds — Arquitetura e contratos

Fonte de verdade para os agentes. Se precisar mudar algo aqui, avise o coordenador antes.

## Stack
- **Node.js 24 sem dependências npm em produção** (só o jsdom, como devDependency, para o smoke test). Usa `node:http`, `node:sqlite` (`DatabaseSync`), `node:crypto` (scrypt, randomBytes) e `node:fs`.
- **Site público e painel:** HTML, CSS e JS vanilla, servidos pelo próprio servidor Node.
- **Banco:** SQLite em `data/jampaleds.db`, criado automaticamente.
- **Imagens:** gravadas em `public/uploads/products/`. O banco guarda só o caminho relativo.
- **Configuração:** arquivo `.env`, carregado com `node --env-file-if-exists=.env`.

## Estrutura e donos (nenhum agente edita arquivos de outro dono)

| Caminho | Dono |
|---|---|
| `package.json`, `.env.example`, `.gitignore`, `server/**` | Backend (programador B) |
| `public/index.html`, `public/css/**`, `public/js/**`, `public/assets/**` | Frontend (programador A) |
| `public/admin/**` | Painel (programador C) |
| `tests/**` | QA (testador) |
| `README.md`, `docs/**` (exceto este arquivo) | Documentador |
| `docs/ARQUITETURA.md` | Coordenador |

`public/uploads/` é escrita apenas pelo servidor em tempo de execução.

## Scripts (package.json)
- `npm start`: roda `node --env-file-if-exists=.env server/server.js`. A porta vem de `PORT`, padrão 3000.
- `npm run setup`: cria `.env` a partir de `.env.example`, se ainda não existir. Gera `SESSION_SECRET` e uma `ADMIN_PASSWORD` aleatória com `ADMIN_USERNAME=admin`, e cria o banco.
- `npm run create-admin -- <usuario>`: cria um admin ou redefine a senha dele. A senha é gerada e impressa uma única vez.
- `npm test`: roda `node --test tests/`.

Ao iniciar, se não houver nenhum admin no banco e `ADMIN_USERNAME`/`ADMIN_PASSWORD` estiverem no ambiente, esse admin é criado.

## Banco (SQLite)
```sql
categories(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE,
           sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
products(id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
         category_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
         description TEXT, specs TEXT /* JSON array de strings ou NULL */,
         image_path TEXT, image_alt TEXT,
         featured INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
         sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
admins(id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
       created_at TEXT NOT NULL, last_login_at TEXT)
sessions(id_hash TEXT PRIMARY KEY /* sha256 do token */, admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
         csrf_token TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)
events(id INTEGER PRIMARY KEY, type TEXT NOT NULL /* 'whatsapp_click' */, context TEXT,
       product_id INTEGER REFERENCES products(id) ON DELETE SET NULL, created_at TEXT NOT NULL)
```
- `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`.
- Datas em ISO 8601 UTC.
- A tabela `events` não guarda IP nem nenhum dado pessoal.
- **Não há seed de produtos nem de categorias.** Nada é inventado: os produtos reais são cadastrados pelo painel.

## Formatos JSON
Produto (formato público e do painel):
```json
{ "id": 1, "name": "…", "slug": "…",
  "category": { "id": 2, "name": "…", "slug": "…" } | null,
  "description": "…" | null, "specs": ["…"] | null,
  "image": { "url": "/uploads/products/1-ab12cd.webp", "alt": "…" } | null,
  "featured": true, "active": true, "sortOrder": 0, "createdAt": "…", "updatedAt": "…" }
```
Categoria: `{ "id", "name", "slug", "sortOrder", "productCount", "activeProductCount" }`.

Erro (todas as rotas): HTTP 4xx/5xx com `{ "error": { "code": "VALIDATION|NOT_FOUND|METHOD_NOT_ALLOWED|UNAUTHORIZED|FORBIDDEN|CONFLICT|RATE_LIMITED|PAYLOAD_TOO_LARGE|UNSUPPORTED_MEDIA|INTERNAL", "message": "texto em pt-BR", "fields": { "name": "…" } } }`. O campo `fields` só aparece em erros de validação.
- Rota de API inexistente: 404 `NOT_FOUND`. Método errado numa rota existente (ex.: `POST /api/products`): 405 `METHOD_NOT_ALLOWED` com o cabeçalho `Allow` (GET implica HEAD).
- IDs nas rotas (`:id`) só na forma canônica: inteiro positivo sem zero à esquerda (`01`, `0`, `1e3` → 404).

## API pública
- `GET /api/health` → `{ "ok": true }`
- `GET /api/products?category=<slug>&q=<texto>` → `{ "products": [...] }`. Retorna só produtos ativos, ordenados por `featured DESC, sort_order, name`. O nome segue a ordem do português, igual ao `localeCompare('pt-BR')` do painel: sem diferenciar maiúsculas nem acentos, e o acento só desempata (Água, Alfa, bola, Écran, Zebra). Na descrição, CRLF/CR vira LF antes da validação. A busca `q` ignora acentos e maiúsculas e procura em nome, descrição, nos itens de specs (não no JSON guardado) e categoria.
- `GET /api/categories` → `{ "categories": [...] }`, só as que têm pelo menos um produto ativo. Aqui `productCount` conta só os produtos ativos (igual a `activeProductCount`); no painel continua contando todos.
- `POST /api/events`, com corpo `{ "type": "whatsapp_click", "context": "hero|product|header|floating|about|catalog|faq|contact|final|footer|reviews|search", "productId": 1|null }`. Responde 204. Aceita `Content-Type` `application/json` ou `text/plain`, porque o `sendBeacon` envia como texto. Limite de 30 eventos por minuto por IP, contados só em memória.

## Autenticação (painel)
- Cookie `jl_session`: token aleatório de 32 bytes, com `HttpOnly; SameSite=Strict; Path=/`. Ganha `Secure` quando `NODE_ENV=production` ou `COOKIE_SECURE=1`. Expira em 12 h.
- Senhas guardadas com scrypt, salt de 16 bytes, no formato `scrypt$N$r$p$salt_b64$hash_b64`. A comparação usa `timingSafeEqual`.
- **CSRF:** toda rota mutável em `/api/admin/*` e `POST /api/auth/logout` exigem o header `X-CSRF-Token` igual ao `csrf_token` da sessão. A requisição também é recusada se o `Origin`, quando presente, for diferente do host.
- Login limitado a 5 falhas a cada 15 min por IP + usuário. A 6ª tentativa recebe 429.
- `POST /api/auth/login` com `{ username, password }` → `{ "user": { "id", "username" }, "csrfToken" }`. Em caso de falha, 401 com mensagem genérica.
- `GET /api/auth/me` → `{ user, csrfToken }`, ou 401.
- `POST /api/auth/logout` → 204.

## API do painel (exige sessão; as rotas mutáveis exigem CSRF)
- `GET /api/admin/stats` → `{ "products": { "total", "active", "inactive", "featured", "withoutImage" }, "categories": { "total", "empty" }, "whatsappClicks": { "last7d", "last30d", "byContext": [{ "context", "count" }], "topProducts": [{ "id", "name", "count" }] }, "recent": [{ "id", "name", "updatedAt" }] }`
- `GET /api/admin/products?q=&category=&status=active|inactive|all` → `{ products }`
- `GET /api/admin/products/:id`
- `POST /api/admin/products` → 201 com o produto. Corpo `{ name, categoryId|null, description|null, specs|null, featured, active, sortOrder }`.
- `PUT /api/admin/products/:id`: aceita atualização parcial com os mesmos campos.
- `DELETE /api/admin/products/:id` → 204. Também apaga o arquivo de imagem.
- `POST /api/admin/products/:id/image` com `{ "data": "data:image/webp;base64,…", "alt": "…" }` → produto atualizado. Substitui a imagem anterior e apaga o arquivo antigo.
- `DELETE /api/admin/products/:id/image` → produto atualizado.
- `GET /api/admin/categories`, `POST /api/admin/categories` com `{ name, sortOrder }`, `PUT /api/admin/categories/:id`, `DELETE /api/admin/categories/:id`. O DELETE devolve 409 `CONFLICT` se a categoria ainda tiver produtos. POST/PUT devolvem 409 `CONFLICT` se já existir categoria com o mesmo nome ignorando acentos e maiúsculas ("Faróis", "FARÓIS" e "Farois" são o mesmo nome).

## Preço (adicionado em 2026-12-04, aprovado pelo cliente)
- **Coluna:** `products.price_cents INTEGER NULL`. A migração roda na inicialização com `ALTER TABLE` quando a coluna ainda não existe.
- **JSON:** `"priceCents": 23500 | null` (público e painel). No POST e no PUT, aceita `priceCents` inteiro entre 0 e 100000000 ou `null`.
- **Painel:** campo "Preço (R$)" opcional, que aceita `235`, `235,00` e `1.234,50`. Vazio vira `null`. A lista mostra uma coluna de preço.
- **Site:** exibe `R$ 235,00` com `Intl.NumberFormat('pt-BR', {style:'currency', currency:'BRL'})` quando `priceCents` é maior que zero. Sem preço (`null` ou `0`), nada é mostrado. O botão continua "Consultar disponibilidade" pelo WhatsApp.
- **Valores:** os preços vêm do catálogo oficial do WhatsApp e nunca são inventados.

## Validação
- `name` (produto e categoria): de 2 a 120 caracteres, já sem espaços nas pontas, com pelo menos um caractere visível (só espaços Unicode, U+200B e afins é 400).
- **Caracteres de controle:** C0 (U+0000 a U+001F) e DEL (U+007F) dão 400 `VALIDATION` em nome, descrição, specs, nome de categoria e texto alternativo. A descrição aceita só `\n` e `\t`.
- `description`: até 2000 caracteres. Vazio vira `null`.
- `specs`: até 20 itens, cada um com até 160 caracteres. Itens vazios são descartados; lista vazia vira `null`.
- `categoryId`: precisa existir. Também aceita `null`.
- `sortOrder`: inteiro de 0 a 9999.
- `image_alt`: até 200 caracteres. Se vier vazio, grava `NULL` e o JSON usa o nome atual do produto (o alt padrão acompanha renomeações). Uma migração idempotente na inicialização zera `image_alt` quando ele é igual ao nome.
- O slug é gerado do nome, sem acentos. Se já existir, recebe sufixo `-2`, `-3` e assim por diante.
- **Imagem:**
  - Até 4 MB depois de decodificada.
  - O tipo é conferido pelos *magic bytes* (JPEG, PNG ou WebP), não pelo cabeçalho.
  - O nome do arquivo é gerado pelo servidor: `<id>-<hex8>.<ext>`.
- **Tamanho do corpo da requisição:** até 6 MB nas rotas de imagem e até 100 KB nas demais. Acima disso, 413.

## Servidor
- Serve os arquivos estáticos de `public/`:
  - `/` responde com `public/index.html`.
  - `/admin` e `/admin/` respondem com `public/admin/index.html`.
  - Não há SPA fallback.
- Proteção contra path traversal (caminhos com `:` dão 404, por causa dos streams alternativos do NTFS como `/index.html::$DATA`), Content-Type correto e `Cache-Control` (`/uploads` e `/assets` com cache longo; HTML com `no-cache`).
- Cabeçalhos de segurança em todas as respostas:
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`.
  - CSP: `default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self' https://wa.me; frame-ancestors 'none'`.
  - Consequência da CSP: o HTML **não pode ter scripts nem estilos inline**. O JSON-LD (`type=application/ld+json`) é aceito porque não é executado.
- Logs sem senhas e sem tokens.

## Frontend público × API
- `public/js/main.js` carrega `GET /api/products` e `GET /api/categories`. Se a requisição falhar (por exemplo em `file://` ou com o servidor fora do ar), usa `window.JAMPA_PRODUCTS` de `products.js`, convertido para o mesmo formato. Se só `/api/categories` falhar, os produtos da API são mantidos e as categorias saem dos próprios produtos.
- A busca e os filtros podem ser feitos no cliente, sobre a lista carregada.
- Em todo clique num link `wa.me`, `navigator.sendBeacon('/api/events', JSON.stringify({type:'whatsapp_click', context, productId}))`, de forma silenciosa e só quando o site é servido por http(s).
- Os links de WhatsApp continuam sendo `https://wa.me/5583987030318?text=<encodeURIComponent>`.

## Painel × API
- `public/admin/index.html`, `admin.css` e `admin.js`, em vanilla. Ao abrir, chama `/api/auth/me` e mostra a tela de login ou o painel.
- Guarda o `csrfToken` apenas em memória e o envia em toda requisição mutável.
- Antes do upload, a imagem é redimensionada no navegador com canvas para no máximo 1600 px e convertida em WebP com qualidade 0.85.

## Avaliações de clientes (adicionado em 2026-12-05, pedido do cliente)

O cliente avalia no próprio site: informa o nome, escolhe o produto que comprou, dá uma nota de 1 a 5 estrelas e pode anexar até 3 fotos (opcional). A avaliação é publicada na hora. O admin pode excluir avaliações pelo painel. Nada é semeado: só aparecem avaliações enviadas por clientes reais.

### Banco
```sql
reviews(id INTEGER PRIMARY KEY, author TEXT NOT NULL,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        product_name TEXT NOT NULL /* nome do produto no momento do envio */,
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        comment TEXT /* opcional */, created_at TEXT NOT NULL)
review_images(id INTEGER PRIMARY KEY, review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
              path TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0)
```
- Criadas por migração idempotente. Não guardam IP, e-mail nem telefone.
- As fotos ficam em `public/uploads/reviews/<reviewId>-<hex8>.<ext>`, com nome gerado pelo servidor.

### JSON de avaliação
```json
{ "id": 1, "author": "Maria", "rating": 5, "comment": "Ficou ótimo" | null,
  "product": { "id": 3, "name": "LED 15.000LM" },
  "images": [{ "url": "/uploads/reviews/1-ab12cd34.webp" }],
  "createdAt": "2026-12-05T12:00:00.000Z" }
```
- `product.id` é `null` se o produto tiver sido excluído depois. `product.name` vem de `product_name`.

### API pública
- `GET /api/reviews?limit=12&offset=0` → `{ "reviews": [...], "summary": { "count": N, "average": 4.6 | null, "distribution": { "1": n, "2": n, "3": n, "4": n, "5": n } }, "hasMore": bool }`.
  - Ordem: mais recentes primeiro.
  - `limit` vai de 1 a 50 (padrão 12) e `offset` é ≥ 0.
  - `average` tem uma casa decimal e é `null` quando não há avaliações.
- `POST /api/reviews` → 201 `{ "review": {...} }`. Corpo JSON:
  ```json
  { "author": "Maria", "productId": 3, "rating": 5, "comment": "…" | null,
    "images": ["data:image/webp;base64,…"], "website": "" }
  ```
  - `author`: de 2 a 60 caracteres, com as mesmas regras de `name` (sem caracteres de controle e com pelo menos um caractere visível).
  - `productId`: tem que ser um produto **ativo**.
  - `rating`: inteiro de 1 a 5.
  - `comment`: opcional, até 1000 caracteres. Aceita `\n` (CRLF vira LF). Vazio vira `null`.
  - `images`: opcional, até 3 data URLs. Cada uma passa pela mesma validação das imagens de produto (magic bytes JPEG/PNG/WebP, até 4 MB decodificada).
  - `website`: campo *honeypot*, que precisa vir vazio ou ausente. Preenchido → 400.
  - Corpo de até 14 MB nesta rota.
  - **Origin obrigatório e igual ao host** (proteção contra envio cruzado). Sem Origin ou com Origin diferente → 403 `FORBIDDEN`. Não exige sessão nem CSRF token.
  - **Limite por IP** (só em memória): 3 avaliações a cada 10 minutos e 10 por dia. Acima disso → 429 `RATE_LIMITED`.
  - Erros de validação no formato padrão `VALIDATION` com `fields`.
  - Se a gravação de uma imagem falhar, nada é salvo: os arquivos já gravados são apagados e a avaliação não é criada.

### API do painel (sessão + CSRF)
- `GET /api/admin/reviews?limit=50&offset=0` → `{ "reviews": [...], "total": N }`, mais recentes primeiro.
- `DELETE /api/admin/reviews/:id` → 204. Apaga também os arquivos das fotos. ID inexistente → 404.
- `GET /api/admin/stats` ganha `"reviews": { "total", "average", "last7d" }`.

### Site
- A seção `#avaliacoes` carrega `GET /api/reviews`.
  - Com avaliações: mostra o resumo (média, estrelas, total e distribuição) e os cards (nome, estrelas, produto, comentário, miniaturas que abrem a foto e data), com "Ver mais avaliações" paginado.
  - Sem avaliações: mostra o convite para ser o primeiro a avaliar.
- O formulário "Avaliar" tem:
  - nome;
  - produto, um `<select>` com os produtos ativos já carregados e agrupados por categoria;
  - estrelas de 1 a 5, como grupo de radios acessível, operável por teclado e com rótulo "N de 5";
  - comentário opcional;
  - até 3 fotos opcionais, com pré-visualização e botão de remover. Antes do envio, o navegador redimensiona para no máximo 1280 px e converte para WebP com qualidade 0.82.
- Validação no cliente igual à do servidor. O botão fica bloqueado enquanto envia, para evitar envio duplo. Ao terminar, mostra uma mensagem de sucesso e a avaliação aparece no topo da lista.
- Se a API não estiver disponível (por exemplo em `file://`), a seção mostra o convite com o link do WhatsApp e esconde o formulário.
- Todo texto do cliente é inserido com `textContent`, nunca com `innerHTML`.
- `window.JAMPA_CONFIG.reviews` deixa de existir. As avaliações vêm só da API.

### Painel
- Nova rota `#/avaliacoes` no menu, com a lista: nome, estrelas, produto, comentário, miniaturas e data. Cada item tem o botão **Excluir**, que pede confirmação (`<dialog>`) e chama `DELETE`.
- O dashboard ganha um indicador de avaliações: total, média e últimos 7 dias.

## Carrinho de compras (adicionado em 2026-12-06, pedido do cliente)

O cliente monta o carrinho ("Minha lista de pedido") no catálogo, informa só o nome (sem login) e toca em "Enviar pedido no WhatsApp". O carrinho é salvo e o WhatsApp da loja abre com o cumprimento, o número do pedido no mês e o link `/carrinho/<id>-<code>`.

### Banco
- `carts`: `id`, `code` (10 caracteres aleatórios, alfabeto sem letras ambíguas), `customer_name`, `month_key` ("AAAA-MM", horário de Brasília), `month_seq` (número do pedido no mês, recomeça em 1 a cada mês; único com `month_key`), `total_cents`, `created_at`.
- `cart_items`: `cart_id` (CASCADE), `position` (ordem do carrinho), `product_id` (SET NULL), `product_name` e `price_cents` do momento do envio, `qty` (1 a 99).
- Lógica em `server/carts.js`.

### API pública
- `POST /api/carts` `{ name, website, items: [{ productId, qty }] }` → 201 `{ cart: { number, ref, url } }`.
  - Exige `Origin` igual ao host. Honeypot `website`.
  - Nome: mesmas regras de `readName`, até 60 caracteres (espaços repetidos viram um só).
  - Até 60 itens; repetidos são somados (máx. 99). Produto precisa existir e estar ativo. Nome e preço vêm do banco; o preço enviado pelo navegador é ignorado.
  - Limites por IP: 5 carrinhos a cada 10 minutos e 30 por dia; 20 respostas 4xx em 10 minutos bloqueiam com 429 antes de ler o corpo.

### Página do carrinho
- `GET /carrinho/<id>-<code>` é montada no servidor (`server/cart-page.js`), sem JavaScript, para o WhatsApp ler `og:title` e `og:image` (foto do primeiro produto).
- Título "Carrinho de compras de {nome}" e "Pedido № N". Os produtos usam o mesmo card do catálogo (`product-card`: foto, selos de lúmens, categoria, nome, preço), com quantidade, valor unitário e subtotal; no fim, o total.
- Foto e categoria vêm do catálogo atual; nome e preço, do momento do envio.
- Código errado: 404 (comparação em tempo constante). `Cache-Control: no-store`, `noindex`. Estilos próprios em `public/css/carrinho.css`.
- O endereço absoluto vem de `PUBLIC_URL` (`.env`); sem ele, do `Host` da requisição.

### Site
- O carrinho fica no `localStorage` (`jampaleds:pedido`); o nome é lembrado em `jampaleds:cliente`. Cada item mostra a foto do catálogo ao lado do nome.
- No envio, o site abre a janela no toque (evita bloqueio de pop-up), faz o `POST` e leva a janela para `wa.me` com `messages.orderLink`. Sem servidor (`file://`), usa `messages.order` (lista em texto com o link de cada foto).
- Não há tela de carrinhos no painel: a loja abre pelo link recebido no WhatsApp.
