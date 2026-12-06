// Página do carrinho (/carrinho/<id>-<code>), montada no servidor, sem JavaScript.
// Os produtos usam o mesmo desenho dos cards do catálogo (css/styles.css); ao lado vai a
// comanda do pedido (resumo em forma de nota) para a loja ler rápido o que é, quantos e quanto.
// O WhatsApp lê as metatags (título e foto do primeiro produto) para a prévia do link.
import { getCartByRef } from './carts.js';
import { getPublicUrl } from './config.js';
import { HttpError } from './http-utils.js';

const priceFormat = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Fortaleza',
});
const timeFormat = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Fortaleza' });
const money = (cents) => priceFormat.format(cents / 100);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const WA_URL = 'https://wa.me/5583987030318';
const WA_TEXT = '(83) 98703-0318';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Mesmos selos do catálogo: potência em lúmens escrita no nome ("LED 40.000LM" -> "40.000 LM"). */
function badges(name) {
  const out = [];
  for (const m of String(name || '').matchAll(/(\d{1,3}(?:\.\d{3})+|\d{3,6})\s*LM\b/gi)) {
    const text = `${m[1]} LM`;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter((w) => w.length > 2 || /\d/.test(w));
  return (words.slice(0, 2).map((w) => w[0]).join('') || String(name || '?').slice(0, 2)).toUpperCase();
}

/** Número do item com dois dígitos, como numa comanda ("01", "02"...). */
const itemNo = (position) => String(position).padStart(2, '0');

function card(item) {
  const tags = badges(item.name);
  const media = item.image
    ? `<div class="product-media product-media--photo"><img src="${esc(item.image.url)}" alt="${esc(item.image.alt)}" width="800" height="800" decoding="async"${item.position > 4 ? ' loading="lazy"' : ''}></div>`
    : `<div class="product-media cart-card__nophoto"><span class="cart-ph" aria-hidden="true">${esc(initials(item.name))}</span><span class="cart-ph__note">Sem foto</span></div>`;
  const unit = item.priceCents
    ? `<p class="product-price">${money(item.priceCents)}<span class="cart-card__unit"> cada</span></p>`
    : '<p class="product-price cart-card__tbc">Preço a confirmar</p>';
  const subtotal = item.priceCents ? money(item.priceCents * item.qty) : 'A confirmar';
  return `              <li class="product-card cart-card${item.available ? '' : ' cart-card--gone'}">
                <div class="product-card__media">
                  ${media}
                  <span class="cart-card__n"><span class="sr-only">Item </span>${itemNo(item.position)}</span>
                  <span class="cart-card__qty" aria-hidden="true">×${item.qty}</span>${tags.length ? `
                  <ul class="product-badges" aria-label="Destaques técnicos">${tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
                </div>
                <div class="product-body">
                  ${item.category ? `<p class="product-category">${esc(item.category)}</p>` : ''}
                  <h3 class="product-name">${esc(item.name)}</h3>
                  ${unit}
                  <dl class="cart-card__lines">
                    <div><dt>Quantidade</dt><dd>${item.qty}</dd></div>
                    <div class="cart-card__sub${item.priceCents ? '' : ' is-tbc'}"><dt>Subtotal</dt><dd>${subtotal}</dd></div>
                  </dl>${item.available ? '' : `
                  <p class="cart-card__gone">Fora do catálogo agora</p>`}
                </div>
              </li>`;
}

/** Linha da comanda: quantidade, nome e subtotal, alinhados como numa nota. */
function receiptLine(item) {
  return `            <li>
              <span class="cart-receipt__qty">${item.qty}×</span>
              <span class="cart-receipt__name">${esc(item.name)}</span>
              <span class="cart-receipt__amount${item.priceCents ? '' : ' is-tbc'}">${item.priceCents ? money(item.priceCents * item.qty) : 'A confirmar'}</span>
            </li>`;
}

const waIcon = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2.6a9.4 9.4 0 0 0-8.1 14.2L2.6 21.4l4.7-1.3A9.4 9.4 0 1 0 12 2.6Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.7 7.5c.3-.5.6-.5.9-.5h.6c.2 0 .5 0 .7.5l.8 1.9c.1.3 0 .5-.1.7l-.5.6c-.2.2-.2.4-.1.6.4.8 1 1.5 1.6 2 .7.6 1.4 1 2.1 1.3.2.1.4.1.6-.1l.7-.8c.2-.2.4-.3.7-.2l1.8.9c.3.1.4.3.4.5 0 .5-.2 1.2-.7 1.6-.5.4-1.2.7-1.9.6-1.2-.1-2.6-.6-4.2-1.9-1.7-1.4-2.8-3-3.2-4.2-.3-1-.1-2 .6-2.5Z" fill="currentColor"/></svg>`;

const arrowIcon = '<svg class="icon cart-action__arrow" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function layout({ title, description, image, url, body }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="theme-color" content="#0A0C11">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:site_name" content="JampaLeds">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">${url ? `
  <meta property="og:url" content="${esc(url)}">` : ''}${image ? `
  <meta property="og:image" content="${esc(image)}">
  <meta name="twitter:card" content="summary_large_image">` : ''}
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600..800&family=Manrope:wght@400;600;700&display=swap">
  <link rel="stylesheet" href="/css/styles.css">
  <link rel="stylesheet" href="/css/carrinho.css">
</head>
<body class="cart-page">
  <header class="cart-top">
    <div class="container cart-top__inner">
      <a class="brand" href="/" aria-label="JampaLeds — ir para o site">
        <svg class="brand-logo" viewBox="0 0 144 26" aria-hidden="true" focusable="false">
          <text x="0" y="22" textLength="142" lengthAdjust="spacingAndGlyphs"><tspan class="brand-jampa">Jampa</tspan><tspan class="brand-leds">Leds</tspan></text>
        </svg>
        <span class="brand-tag">Iluminação automotiva</span>
      </a>
    </div>
    <div class="kelvin-bar" aria-hidden="true"></div>
  </header>
  <main class="cart-main">
    <div class="container">
${body}
    </div>
  </main>
  <footer class="cart-foot">
    <div class="container cart-foot__inner">
      <div class="cart-foot__text">
        <p class="cart-foot__title">Dúvidas sobre este pedido?</p>
        <p>JampaLeds · LED automotivo em João Pessoa — PB</p>
      </div>
      <nav class="cart-foot__actions" aria-label="Contato e catálogo">
        <a class="cart-action cart-action--catalog" href="/#catalogo">
          <span class="cart-action__text"><span class="cart-action__kicker">Site da loja</span><span class="cart-action__label">Ver o catálogo</span></span>
          ${arrowIcon}
        </a>
        <a class="cart-action cart-action--wa" href="${WA_URL}" target="_blank" rel="noopener">
          <span class="cart-action__icon">${waIcon}</span>
          <span class="cart-action__text"><span class="cart-action__kicker">Falar no WhatsApp</span><span class="cart-action__label">${WA_TEXT}</span></span>
        </a>
      </nav>
    </div>
  </footer>
</body>
</html>
`;
}

export function renderCartPage(req, res, { db, ref }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError('METHOD_NOT_ALLOWED', 'Método não permitido.', { headers: { Allow: 'GET, HEAD' } });
  }
  const base = getPublicUrl(req);
  let html;
  let status = 200;
  try {
    const cart = getCartByRef(db, ref);
    const count = cart.items.reduce((sum, item) => sum + item.qty, 0);
    const itemsText = plural(count, 'item', 'itens');
    const productsText = plural(cart.items.length, 'produto', 'produtos');
    const cover = cart.items.find((item) => item.image);
    const title = `Carrinho de compras de ${cart.customerName}`;
    const unpriced = cart.items.some((item) => !item.priceCents);
    const created = new Date(cart.createdAt);
    const date = dateFormat.format(created);
    const time = timeFormat.format(created);
    const total = cart.totalCents ? money(cart.totalCents) : 'A confirmar';
    html = layout({
      title: `${title} — Pedido № ${cart.number} | JampaLeds`,
      description: `${itemsText}${cart.totalCents ? ` · Total ${money(cart.totalCents)}` : ''} · ` +
        cart.items.slice(0, 3).map((item) => `${item.qty}x ${item.name}`).join(', ') + (cart.items.length > 3 ? '…' : ''),
      image: cover && base ? base + cover.image.url : null,
      url: base ? `${base}/carrinho/${cart.ref}` : null,
      body: `      <div class="cart-layout">
        <div class="cart-col">
          <div class="cart-head">
            <div class="cart-ticket">
              <p class="cart-ticket__no"><span class="cart-ticket__label">Pedido</span> <strong>№ ${cart.number}</strong></p>
              <dl class="cart-ticket__meta">
                <div><dt>Data</dt><dd><time datetime="${esc(cart.createdAt)}">${esc(date)}</time></dd></div>
                <div><dt>Hora</dt><dd>${esc(time)}</dd></div>
              </dl>
            </div>
            <h1 class="cart-title cart-title--cart"><span class="cart-title__lead">Carrinho de compras de</span> <span class="cart-title__name">${esc(cart.customerName)}</span></h1>
            <dl class="cart-glance">
              <div><dt>Produtos</dt><dd>${cart.items.length}</dd></div>
              <div><dt>Itens</dt><dd>${count}</dd></div>
              <div class="cart-glance__total"><dt>Total</dt><dd>${total}</dd></div>
            </dl>
          </div>
          <section class="cart-items" aria-labelledby="cart-items-title">
            <h2 class="cart-section-title" id="cart-items-title">Produtos <span>${productsText} · ${itemsText}</span></h2>
            <ul class="product-grid cart-grid">
${cart.items.map(card).join('\n')}
            </ul>
          </section>
        </div>
        <aside class="cart-receipt" aria-labelledby="cart-receipt-title">
          <h2 class="cart-section-title" id="cart-receipt-title">Comanda</h2>
          <dl class="cart-receipt__meta">
            <div><dt>Pedido</dt><dd>№ ${cart.number}</dd></div>
            <div><dt>Cliente</dt><dd>${esc(cart.customerName)}</dd></div>
            <div><dt>Data</dt><dd>${esc(date)} · ${esc(time)}</dd></div>
          </dl>
          <ol class="cart-receipt__lines" aria-label="Itens do pedido">
${cart.items.map(receiptLine).join('\n')}
          </ol>
          <dl class="cart-receipt__total">
            <div><dt>Total <span>(${itemsText})</span></dt><dd>${total}</dd></div>
          </dl>
          ${unpriced ? '<p class="cart-receipt__note cart-receipt__note--warn">Produtos sem preço no catálogo não entram no total.</p>' : ''}
          <p class="cart-receipt__note">Valores do catálogo no momento do pedido.</p>
        </aside>
      </div>`,
    });
  } catch (err) {
    if (!(err instanceof HttpError) || err.code !== 'NOT_FOUND') throw err;
    status = 404;
    html = layout({
      title: 'Carrinho não encontrado | JampaLeds',
      description: 'Este link de carrinho não existe.',
      body: `      <div class="cart-missing">
        <p class="cart-kicker"><span class="cart-kicker__tag">Erro 404</span></p>
        <h1 class="cart-title"><span class="cart-title__name">Carrinho não encontrado</span></h1>
        <p class="cart-missing__text">Confira o link recebido no WhatsApp: ele precisa estar completo, do jeito que foi enviado.</p>
        <div class="cart-missing__actions">
          <a class="btn btn--primary" href="/">Ir para o catálogo</a>
          <a class="btn btn--ghost" href="${WA_URL}" target="_blank" rel="noopener">${waIcon}<span>Falar com a loja</span></a>
        </div>
      </div>`,
    });
  }
  const body = Buffer.from(html);
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.end(req.method === 'HEAD' ? undefined : body);
}
