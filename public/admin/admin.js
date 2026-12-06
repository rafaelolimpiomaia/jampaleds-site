/* =========================================================
   JampaLeds — Painel administrativo (vanilla, sem dependências)
   Contrato da API: docs/ARQUITETURA.md. UI: docs/DESIGN.md, Parte B.
   CSP estrita: nada de HTML inline com estilos; estilos dinâmicos só
   via el.style.setProperty('--v', n).
   ========================================================= */
(() => {
  'use strict';

  const MAX_IMAGE_SIDE = 1600;
  const IMAGE_QUALITY = 0.85;
  const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
  const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
  const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_SPECS = 20;
  const TOAST_MS = 5000;

  const MSG = {
    network: 'Sem conexão com o servidor.',
    tooLarge: 'A foto ficou grande demais. Tente outra imagem.',
    unsupported: 'Formato não aceito. Use JPEG, PNG ou WebP.',
    server: 'Algo deu errado no servidor. Tente de novo em instantes.',
    expired: 'Sua sessão expirou. Entre de novo.',
    loggedOut: 'Você saiu do painel.',
    badLogin: 'Usuário ou senha incorretos.',
    rateLimited: 'Muitas tentativas. Aguarde até 15 minutos e tente de novo.',
  };

  const CONTEXT_LABELS = {
    hero: 'Topo (hero)',
    product: 'Botão do produto',
    header: 'Cabeçalho',
    floating: 'Botão flutuante',
    about: 'Sobre',
    catalog: 'Catálogo',
    faq: 'Dúvidas',
    contact: 'Contato',
    final: 'Chamada final',
    footer: 'Rodapé',
    reviews: 'Avaliações',
    search: 'Busca sem resultado',
  };

  const state = {
    user: null,
    csrf: null,
    route: null,
    params: new URLSearchParams(),
    products: [],
    productsLoaded: false,
    categories: [],
    filters: { q: '', category: '', status: 'all', noImage: false, featured: false },
    categoryFilterEmpty: false,
    reviews: [],
    reviewsTotal: 0,
    reviewsLoaded: false,
  };

  const REVIEWS_PAGE = 50;

  /* ---------- Utilidades ---------- */

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === 'class') el.className = value;
        else if (key === 'text') el.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
        else el.setAttribute(key, value === true ? '' : String(value));
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      el.append(child.nodeType ? child : String(child));
    }
    return el;
  }

  function normalize(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  }

  function initials(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((words[0] || '?')[0] + (words[1] ? words[1][0] : '')).toUpperCase();
  }

  const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  function formatPrice(cents) {
    return cents == null ? '' : currency.format(cents / 100);
  }

  /** "235", "235,00", "1.234,50" (e "R$ 235") → centavos; vazio → null; inválido → NaN. */
  function parsePrice(text) {
    const value = String(text || '').replace(/^R\$\s*/i, '').replace(/\s+/g, '');
    if (!value) return null;
    const match = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(value);
    if (!match) return Number.NaN;
    const reais = Number(match[1].replace(/\./g, ''));
    const cents = Number((match[2] || '0').padEnd(2, '0'));
    return reais * 100 + cents;
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
  }

  function formatDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function debounce(fn, ms) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  function isTyping(target) {
    if (!target) return false;
    const tag = target.tagName;
    return target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function setBusy(button, busy, busyText) {
    if (!button) return;
    if (busy) {
      if (busyText) {
        button.dataset.label = button.textContent;
        button.textContent = busyText;
      }
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    } else {
      if (button.dataset.label) {
        button.textContent = button.dataset.label;
        delete button.dataset.label;
      }
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }

  /* ---------- API ---------- */

  class ApiError extends Error {
    constructor(status, code, message, fields) {
      super(message);
      this.status = status;
      this.code = code || '';
      this.fields = fields || null;
    }
  }

  function messageFor(status, apiMessage) {
    if (status === 413) return MSG.tooLarge;
    if (status === 415) return MSG.unsupported;
    if (status >= 500) return MSG.server;
    return apiMessage || `A requisição foi recusada (código ${status}). Tente de novo.`;
  }

  async function api(method, url, body, options = {}) {
    const headers = { Accept: 'application/json' };
    const init = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf;

    let res;
    try {
      res = await fetch(url, init);
    } catch {
      throw new ApiError(0, 'NETWORK', MSG.network);
    }
    if (res.status === 204) return null;

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = (data && data.error) || {};
      const error = new ApiError(res.status, err.code, messageFor(res.status, err.message), err.fields);
      if (res.status === 401 && !options.noAuthRedirect) sessionExpired();
      throw error;
    }
    return data;
  }

  /* ---------- Toasts ---------- */

  const toastBox = $('#toasts');

  function toastHost() {
    const open = $$('dialog[open]');
    return open.length ? open[open.length - 1] : document.body;
  }

  function toast(message, kind = 'ok') {
    const host = toastHost();
    if (toastBox.parentElement !== host) host.append(toastBox);

    const item = h('div', { class: `toast${kind === 'error' ? ' toast--error' : ''}`, role: kind === 'error' ? 'alert' : 'status' },
      h('p', { class: 'toast__text', text: message }));
    const close = h('button', { class: 'btn btn--ghost btn--icon btn--sm', type: 'button', 'aria-label': 'Fechar aviso', text: '✕' });
    item.append(close);

    let remaining = TOAST_MS;
    let started = Date.now();
    let timer = setTimeout(remove, remaining);

    function remove() {
      clearTimeout(timer);
      item.remove();
    }
    function pause() {
      clearTimeout(timer);
      remaining -= Date.now() - started;
    }
    function resume() {
      started = Date.now();
      clearTimeout(timer);
      timer = setTimeout(remove, Math.max(remaining, 1200));
    }
    close.addEventListener('click', remove);
    item.addEventListener('mouseenter', pause);
    item.addEventListener('mouseleave', resume);
    item.addEventListener('focusin', pause);
    item.addEventListener('focusout', resume);
    toastBox.append(item);
  }

  function resetToastHost() {
    if (toastBox.parentElement !== document.body) document.body.append(toastBox);
  }

  /* ---------- Confirmação ---------- */

  const confirmDialog = $('#confirm-dialog');

  /**
   * Abre o diálogo de confirmação. `action` roda ao confirmar; se lançar ApiError,
   * a mensagem aparece no próprio diálogo (usado no 409 de categorias).
   */
  function confirmAction({ title, text, okLabel, action, infoOnly = false }) {
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    $('#confirm-error').textContent = '';
    const ok = $('#confirm-ok');
    const cancel = $('#confirm-cancel');
    ok.textContent = okLabel || '';
    ok.hidden = infoOnly;
    cancel.textContent = infoOnly ? 'Fechar' : 'Cancelar';

    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        confirmDialog.removeEventListener('close', onClose);
        if (confirmDialog.open) confirmDialog.close();
        resetToastHostIfIdle();
        resolve(result);
      };
      const onCancel = () => finish(false);
      const onClose = () => finish(false);
      const onOk = async () => {
        setBusy(ok, true);
        cancel.disabled = true;
        try {
          await action();
          setBusy(ok, false);
          cancel.disabled = false;
          finish(true);
        } catch (err) {
          setBusy(ok, false);
          cancel.disabled = false;
          if (err instanceof ApiError && err.status === 401) {
            finish(false);
            return;
          }
          $('#confirm-error').textContent = err.message;
          if (err instanceof ApiError && err.status === 409) {
            ok.hidden = true;
            cancel.textContent = 'Fechar';
          }
          cancel.focus();
        }
      };
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      confirmDialog.addEventListener('close', onClose);
      confirmDialog.showModal();
      cancel.focus();
    });
  }

  function resetToastHostIfIdle() {
    if (!$$('dialog[open]').length) resetToastHost();
    else toastHost().append(toastBox);
  }

  /* ---------- Sessão e login ---------- */

  const bootView = $('#boot');
  const loginView = $('#login-view');
  const appView = $('#app');
  const loginForm = $('#login-form');
  const loginUser = $('#login-username');
  const loginPass = $('#login-password');
  const loginError = $('#login-error');
  const loginNotice = $('#login-notice');
  const loginSubmit = $('#login-submit');
  const loginToggle = $('#login-toggle');
  let loginLockTimer = null;

  function closeAllDialogs() {
    for (const dlg of $$('dialog[open]')) dlg.close();
    resetToastHost();
  }

  function showLogin(notice) {
    closeAllDialogs();
    state.user = null;
    state.csrf = null;
    state.products = [];
    state.productsLoaded = false;
    state.categories = [];
    state.filters = { q: '', category: '', status: 'all', noImage: false, featured: false };
    state.reviews = [];
    state.reviewsTotal = 0;
    state.reviewsLoaded = false;
    bootView.hidden = true;
    appView.hidden = true;
    loginView.hidden = false;
    loginNotice.textContent = notice || '';
    loginError.textContent = '';
    loginPass.value = '';
    loginPass.type = 'password';
    loginToggle.setAttribute('aria-pressed', 'false');
    loginToggle.textContent = 'Mostrar senha';
    document.title = 'Entrar | Painel JampaLeds';
    (loginUser.value ? loginPass : loginUser).focus();
  }

  function showApp() {
    bootView.hidden = true;
    loginView.hidden = true;
    appView.hidden = false;
    $('#sidebar-user').textContent = state.user ? `Conectado como ${state.user.username}` : '';
    onRoute();
  }

  let expiredShown = false;
  function sessionExpired() {
    if (!state.user || expiredShown) return;
    expiredShown = true;
    showLogin(MSG.expired);
    setTimeout(() => { expiredShown = false; }, 500);
  }

  async function checkSession() {
    try {
      const data = await api('GET', '/api/auth/me', undefined, { noAuthRedirect: true });
      state.user = data.user;
      state.csrf = data.csrfToken;
      showApp();
    } catch (err) {
      showLogin(err.status === 401 ? '' : err.message);
    }
  }

  loginToggle.addEventListener('click', (event) => {
    const btn = event.currentTarget;
    const show = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(show));
    loginPass.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Ocultar senha' : 'Mostrar senha';
  });

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (loginLockTimer) return;
    loginError.textContent = '';
    loginNotice.textContent = '';
    const username = loginUser.value.trim();
    const password = loginPass.value;
    if (!username || !password) {
      loginError.textContent = 'Preencha usuário e senha.';
      (username ? loginPass : loginUser).focus();
      return;
    }
    setBusy(loginSubmit, true, 'Entrando…');
    loginForm.setAttribute('aria-busy', 'true');
    try {
      const data = await api('POST', '/api/auth/login', { username, password }, { noAuthRedirect: true });
      state.user = data.user;
      state.csrf = data.csrfToken;
      loginPass.value = '';
      setBusy(loginSubmit, false);
      if (!location.hash || location.hash === '#' || location.hash === '#/') history.replaceState(null, '', '#/painel');
      showApp();
    } catch (err) {
      setBusy(loginSubmit, false);
      if (err.status === 401) {
        loginError.textContent = MSG.badLogin;
        loginPass.select();
        loginPass.focus();
      } else if (err.status === 429) {
        loginError.textContent = err.message || MSG.rateLimited;
        loginSubmit.disabled = true;
        loginLockTimer = setTimeout(() => {
          loginLockTimer = null;
          loginSubmit.disabled = false;
          loginError.textContent = '';
        }, 60000);
      } else {
        loginError.textContent = err.message;
      }
    } finally {
      loginForm.removeAttribute('aria-busy');
    }
  });

  async function logout() {
    try {
      await api('POST', '/api/auth/logout', undefined, { noAuthRedirect: true });
    } catch {
      /* A sessão local é descartada de qualquer forma. */
    }
    history.replaceState(null, '', location.pathname);
    showLogin(MSG.loggedOut);
  }

  for (const btn of $$('[data-action="logout"]')) btn.addEventListener('click', logout);

  /* ---------- Roteamento ---------- */

  const ROUTES = { painel: renderDashboard, produtos: enterProducts, categorias: enterCategories, avaliacoes: enterReviews };
  const TITLES = { painel: 'Painel', produtos: 'Produtos', categorias: 'Categorias', avaliacoes: 'Avaliações' };

  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, query = ''] = raw.split('?');
    // Object.hasOwn: "#/constructor" ou "#/__proto__" não podem casar com propriedades herdadas.
    return { path: Object.hasOwn(ROUTES, path) ? path : 'painel', params: new URLSearchParams(query) };
  }

  function onRoute() {
    if (!state.user) return;
    const { path, params } = parseHash();
    if (!location.hash.startsWith(`#/${path}`)) {
      history.replaceState(null, '', `#/${path}`);
    }
    state.route = path;
    state.params = params;
    if ($('#product-dialog').open) $('#product-dialog').close();

    for (const view of $$('[data-view]')) view.hidden = view.dataset.view !== path;
    for (const link of $$('[data-route]')) {
      if (link.dataset.route === path) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.title = `${TITLES[path]} | Painel JampaLeds`;
    const heading = $(`#view-${path} .page-title`);
    if (heading) heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    ROUTES[path](params);
  }

  window.addEventListener('hashchange', onRoute);

  /* ---------- Estados genéricos ---------- */

  function errorState(message, retry) {
    return h('div', { class: 'state state--error' },
      h('p', { class: 'state__title', role: 'alert', text: message }),
      h('button', { class: 'btn btn--ghost', type: 'button', onclick: retry, text: 'Tentar de novo' }));
  }

  /* ---------- 3. Painel ---------- */

  const dashBody = $('#dash-body');

  function dashSkeleton() {
    return h('div', { class: 'dash', 'aria-hidden': 'true' },
      h('div', { class: 'stats' }, Array.from({ length: 5 }, () => h('span', { class: 'skeleton skeleton--stat' }))),
      h('div', { class: 'dash__grid' }, h('span', { class: 'skeleton skeleton--block' }), h('span', { class: 'skeleton skeleton--block' })));
  }

  async function renderDashboard() {
    dashBody.setAttribute('aria-busy', 'true');
    dashBody.replaceChildren(h('p', { class: 'sr-only', text: 'Carregando os números…' }), dashSkeleton());
    let stats;
    try {
      stats = await api('GET', '/api/admin/stats');
    } catch (err) {
      if (err.status === 401) return;
      dashBody.removeAttribute('aria-busy');
      dashBody.replaceChildren(errorState(
        err.status === 0 ? `Não foi possível carregar os números. ${MSG.network}` : 'Não foi possível carregar os números.',
        renderDashboard));
      return;
    }
    if (state.route !== 'painel') return;
    dashBody.removeAttribute('aria-busy');
    dashBody.replaceChildren(buildDashboard(stats));
  }

  function statTile(value, label, href, warn) {
    const tag = href ? 'a' : 'div';
    return h(tag, { class: `stat${warn && value > 0 ? ' stat--warn' : ''}`, href },
      h('span', { class: 'stat__value', text: String(value) }),
      h('span', { class: 'stat__label', text: label }),
      href && value > 0 ? h('span', { class: 'stat__more', 'aria-hidden': 'true', text: 'Ver lista →' }) : null);
  }

  function buildDashboard(stats) {
    const p = stats.products || {};
    const c = stats.categories || {};
    const w = stats.whatsappClicks || {};
    const root = h('div', { class: 'dash' });

    const totalProducts = p.total || 0;
    const totalCategories = c.total || 0;
    if (totalCategories === 0 || totalProducts === 0) root.append(buildGuide(totalCategories, totalProducts, p.withoutImage || 0));

    root.append(h('section', { 'aria-labelledby': 'dash-catalog' },
      h('h2', { class: 'sr-only', id: 'dash-catalog', text: 'Catálogo' }),
      h('div', { class: 'stats' },
        statTile(p.active || 0, 'Produtos ativos', null),
        statTile(p.inactive || 0, 'Inativos', null),
        statTile(p.featured || 0, 'Em destaque', null),
        statTile(p.withoutImage || 0, 'Sem foto', '#/produtos?semfoto=1', true),
        statTile(c.empty || 0, 'Categorias vazias', '#/categorias?vazias=1', true))));

    const grid = h('div', { class: 'dash__grid' });

    const clicks = h('section', { class: 'card', 'aria-labelledby': 'dash-wa' },
      h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'dash-wa', text: 'Cliques no WhatsApp' })));
    if (!w.last30d) {
      clicks.append(h('p', { class: 'muted', text: 'Nenhum clique no WhatsApp nos últimos 30 dias. Os cliques são contados quando o site está no ar pelo servidor.' }));
    } else {
      clicks.append(h('div', { class: 'totals' },
        h('div', { class: 'stat__total' },
          h('span', { class: 'stat__value', text: String(w.last7d || 0) }), ' ',
          h('span', { class: 'stat__label', text: 'últimos 7 dias' })),
        h('div', { class: 'stat__total' },
          h('span', { class: 'stat__value', text: String(w.last30d || 0) }), ' ',
          h('span', { class: 'stat__label', text: 'últimos 30 dias' }))));

      const byContext = (w.byContext || []).slice().sort((a, b) => b.count - a.count);
      if (byContext.length) {
        const max = Math.max(...byContext.map((item) => item.count), 1);
        const bars = h('ul', { class: 'bars', 'aria-label': 'Cliques por origem, últimos 30 dias' });
        for (const item of byContext) {
          const fill = h('span', { class: 'bar__fill' });
          fill.style.setProperty('--v', String(item.count / max));
          bars.append(h('li', { class: 'bar' },
            h('span', { text: CONTEXT_LABELS[item.context] || (item.context ? item.context : 'Sem origem') }),
            h('span', { class: 'bar__value', text: String(item.count) }),
            h('span', { class: 'bar__track', 'aria-hidden': 'true' }, fill)));
        }
        clicks.append(h('h3', { class: 'label', text: 'Por origem' }), bars);
      }
    }
    grid.append(clicks);

    const top = h('section', { class: 'card', 'aria-labelledby': 'dash-top' },
      h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'dash-top', text: 'Produtos mais pedidos' })));
    const topProducts = w.topProducts || [];
    if (!topProducts.length) {
      top.append(h('p', { class: 'muted', text: 'Ainda não há cliques ligados a um produto.' }));
    } else {
      top.append(h('ol', { class: 'rank' }, topProducts.map((item) => h('li', null,
        h('a', { class: 'rank__name btn--link', href: `#/produtos?editar=${item.id}`, text: item.name }),
        h('span', { class: 'bar__value', text: plural(item.count, 'clique', 'cliques') })))));
    }
    grid.append(top);

    const recent = h('section', { class: 'card', 'aria-labelledby': 'dash-recent' },
      h('div', { class: 'section-head' },
        h('h2', { class: 'section-title', id: 'dash-recent', text: 'Atualizados recentemente' }),
        h('a', { class: 'btn--link', href: '#/produtos', text: 'Ver todos' })));
    const recentItems = stats.recent || [];
    if (!recentItems.length) {
      recent.append(h('p', { class: 'muted', text: 'Nenhum produto cadastrado ainda.' }));
    } else {
      recent.append(h('ul', { class: 'recent' }, recentItems.map((item) => h('li', null,
        h('span', { class: 'recent__name' }, item.name, h('span', { class: 'recent__meta', text: formatDate(item.updatedAt) })),
        h('a', { class: 'btn btn--ghost btn--sm', href: `#/produtos?editar=${item.id}`, 'aria-label': `Editar ${item.name}`, text: 'Editar' })))));
    }
    grid.append(recent);
    grid.append(buildReviewsCard(stats.reviews));

    root.append(grid);
    return root;
  }

  /** O campo `stats.reviews` pode não vir (backend antigo): cada número vira "—". */
  function buildReviewsCard(reviews) {
    const r = reviews && typeof reviews === 'object' ? reviews : {};
    const count = (value) => (Number.isFinite(value) ? String(value) : '—');
    const total = (label, value) => h('div', { class: 'stat__total' },
      h('span', { class: 'stat__value', text: value }), ' ',
      h('span', { class: 'stat__label', text: label }));
    return h('section', { class: 'card', 'aria-labelledby': 'dash-reviews' },
      h('div', { class: 'section-head' },
        h('h2', { class: 'section-title', id: 'dash-reviews', text: 'Avaliações de clientes' }),
        h('a', { class: 'btn--link', href: '#/avaliacoes', text: 'Ver avaliações' })),
      h('div', { class: 'totals' },
        total('no total', count(r.total)),
        total('média de 5', formatAverage(r.average)),
        total('últimos 7 dias', count(r.last7d))));
  }

  function formatAverage(value) {
    return Number.isFinite(value) ? value.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—';
  }

  function buildGuide(totalCategories, totalProducts, withoutImage) {
    const current = totalCategories === 0 ? 1 : totalProducts === 0 ? 2 : 3;
    const steps = [
      { text: 'Cadastre a primeira categoria', label: 'Ir para categorias', run: () => { location.hash = '#/categorias'; } },
      { text: 'Cadastre o primeiro produto', label: 'Novo produto', run: () => { location.hash = '#/produtos?novo=1'; } },
      { text: 'Adicione a foto', label: 'Ver produtos sem foto', run: () => { location.hash = withoutImage ? '#/produtos?semfoto=1' : '#/produtos'; } },
    ];
    return h('section', { class: 'card guide', 'aria-labelledby': 'dash-guide' },
      h('h2', { class: 'section-title', id: 'dash-guide', text: 'Comece por aqui' }),
      h('ol', { class: 'guide__steps' }, steps.map((step, i) => {
        const n = i + 1;
        const cls = n === current ? ' guide__step--current' : n < current ? ' guide__step--done' : '';
        return h('li', { class: `guide__step${cls}`, 'aria-current': n === current ? 'step' : null },
          h('span', { class: 'guide__num', 'aria-hidden': 'true', text: n < current ? '✓' : String(n) }),
          h('span', null, h('span', { class: 'sr-only', text: `Passo ${n}${n < current ? ' (concluído)' : ''}: ` }), step.text),
          h('button', { class: `btn btn--sm ${n === current ? 'btn--primary' : 'btn--ghost'}`, type: 'button', onclick: step.run, text: step.label }));
      })));
  }

  /* ---------- Categorias (dados compartilhados) ---------- */

  async function loadCategories() {
    const data = await api('GET', '/api/admin/categories');
    state.categories = (data.categories || []).slice().sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name, 'pt-BR'));
    fillCategorySelects();
    return state.categories;
  }

  function fillCategorySelects() {
    const filter = $('#product-category-filter');
    const keepFilter = state.filters.category;
    filter.replaceChildren(h('option', { value: '', text: 'Todas' }), h('option', { value: 'none', text: 'Sem categoria' }),
      ...state.categories.map((cat) => h('option', { value: String(cat.id), text: cat.name })));
    filter.value = keepFilter && (keepFilter === 'none' || state.categories.some((c) => String(c.id) === keepFilter)) ? keepFilter : '';
    if (filter.value !== state.filters.category) state.filters.category = filter.value;

    const select = $('#pf-category');
    const keep = select.value;
    select.replaceChildren(h('option', { value: '', text: 'Sem categoria' }),
      ...state.categories.map((cat) => h('option', { value: String(cat.id), text: cat.name })));
    select.value = state.categories.some((c) => String(c.id) === keep) ? keep : '';
  }

  /* ---------- 4. Produtos ---------- */

  const productList = $('#product-list');
  const productCount = $('#product-count');
  const productSearch = $('#product-search');

  async function enterProducts(params) {
    if (params.has('status') || params.has('semfoto') || params.has('destaque')) {
      state.filters = {
        q: '',
        category: '',
        status: ['active', 'inactive'].includes(params.get('status')) ? params.get('status') : 'all',
        noImage: params.get('semfoto') === '1',
        featured: params.get('destaque') === '1',
      };
      history.replaceState(null, '', '#/produtos');
    }
    syncFilterControls();

    const loaded = await loadProducts();
    if (!loaded || state.route !== 'produtos') return;

    const editId = Number(params.get('editar'));
    if (editId) {
      history.replaceState(null, '', '#/produtos');
      const product = state.products.find((item) => item.id === editId);
      if (product) openProductDrawer(product);
      else if (state.productsLoaded) toast('Produto não encontrado.', 'error');
    } else if (params.get('novo') === '1') {
      history.replaceState(null, '', '#/produtos');
      if (state.productsLoaded) openProductDrawer(null);
    }
  }

  let productsRequest = 0;

  /** Carrega produtos e categorias. Devolve false se a resposta ficou obsoleta ou falhou. */
  async function loadProducts() {
    const request = ++productsRequest;
    productList.setAttribute('aria-busy', 'true');
    productCount.textContent = '';
    productList.replaceChildren(h('p', { class: 'sr-only', text: 'Carregando produtos…' }),
      h('div', { class: 'skeleton-list', 'aria-hidden': 'true' }, Array.from({ length: 4 }, () => h('span', { class: 'skeleton skeleton--row' }))));
    try {
      const [data] = await Promise.all([api('GET', '/api/admin/products?status=all'), loadCategories()]);
      if (request !== productsRequest) return false;
      state.products = data.products || [];
      state.productsLoaded = true;
      productList.removeAttribute('aria-busy');
      renderProducts();
      return true;
    } catch (err) {
      if (request !== productsRequest) return false;
      state.productsLoaded = false;
      if (err.status === 401) return false;
      productList.removeAttribute('aria-busy');
      productList.replaceChildren(errorState(
        err.status === 0 ? `Não foi possível carregar os produtos. ${MSG.network}` : 'Não foi possível carregar os produtos.',
        loadProducts));
      return false;
    }
  }

  function filteredProducts() {
    const f = state.filters;
    const q = normalize(f.q);
    return state.products.filter((p) => {
      if (f.status === 'active' && !p.active) return false;
      if (f.status === 'inactive' && p.active) return false;
      if (f.category === 'none' && p.category) return false;
      if (f.category && f.category !== 'none' && (!p.category || String(p.category.id) !== f.category)) return false;
      if (f.noImage && p.image) return false;
      if (f.featured && !p.featured) return false;
      if (q) {
        const haystack = normalize([p.name, p.description, (p.specs || []).join(' '), p.category && p.category.name].join(' '));
        if (!haystack.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => (Number(b.featured) - Number(a.featured)) || (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name, 'pt-BR'));
  }

  function syncFilterControls() {
    productSearch.value = state.filters.q;
    for (const radio of $$('input[name="product-status"]')) radio.checked = radio.value === state.filters.status;
    $('#product-category-filter').value = state.filters.category;
  }

  function renderChips() {
    const chips = $('#product-chips');
    chips.replaceChildren();
    const add = (label, clear) => chips.append(h('span', { class: 'chip' }, label,
      h('button', { class: 'btn btn--icon btn--sm', type: 'button', 'aria-label': `Remover filtro: ${label}`, text: '✕', onclick: clear })));
    if (state.filters.noImage) add('Só sem foto', () => { state.filters.noImage = false; renderProducts(); });
    if (state.filters.featured) add('Só em destaque', () => { state.filters.featured = false; renderProducts(); });
  }

  function clearFilters() {
    state.filters = { q: '', category: '', status: 'all', noImage: false, featured: false };
    syncFilterControls();
    renderProducts();
    productSearch.focus();
  }

  function renderProducts() {
    renderChips();
    if (!state.productsLoaded) return;
    const list = filteredProducts();
    const total = state.products.length;

    if (!total) {
      productCount.textContent = '';
      productList.replaceChildren(h('div', { class: 'state' },
        h('p', { class: 'state__title', text: 'Nenhum produto cadastrado ainda.' }),
        h('button', { class: 'btn btn--primary', type: 'button', text: 'Cadastrar o primeiro produto', onclick: () => openProductDrawer(null) })));
      return;
    }

    productCount.textContent = list.length === total
      ? plural(total, 'produto', 'produtos')
      : `${plural(list.length, 'produto encontrado', 'produtos encontrados')} de ${total}`;

    if (!list.length) {
      const term = state.filters.q.trim();
      productList.replaceChildren(h('div', { class: 'state' },
        h('p', { class: 'state__title', text: term ? `Nenhum produto encontrado para "${term}".` : 'Nenhum produto encontrado com esses filtros.' }),
        h('button', { class: 'btn btn--ghost', type: 'button', text: 'Limpar filtros', onclick: clearFilters })));
      return;
    }

    const table = h('table', { class: 'table table--cards product-table' },
      h('caption', { class: 'sr-only', text: 'Produtos cadastrados' }),
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, h('span', { class: 'sr-only', text: 'Foto' })),
        h('th', { scope: 'col', text: 'Nome' }),
        h('th', { scope: 'col', text: 'Categoria' }),
        h('th', { scope: 'col', text: 'Preço' }),
        h('th', { scope: 'col', text: 'Status' }),
        h('th', { scope: 'col', text: 'Destaque' }),
        h('th', { scope: 'col' }, h('span', { class: 'sr-only', text: 'Ações' })))),
      h('tbody', null, list.map(productRow)));
    applyTableRoles(table);
    productList.replaceChildren(table);
  }

  /**
   * No mobile a tabela vira cartões (display grid), o que apaga a semântica
   * nativa em alguns navegadores: os papéis ARIA a restauram. data-label
   * alimenta os rótulos visíveis dos cartões.
   */
  function applyTableRoles(table) {
    table.setAttribute('role', 'table');
    const labels = $$('thead th', table).map((th) => ($('.sr-only', th) ? '' : th.textContent.trim()));
    for (const group of $$('thead, tbody', table)) group.setAttribute('role', 'rowgroup');
    for (const row of $$('tr', table)) {
      row.setAttribute('role', 'row');
      Array.from(row.children).forEach((cell, i) => {
        if (cell.tagName === 'TH') {
          cell.setAttribute('role', cell.getAttribute('scope') === 'row' ? 'rowheader' : 'columnheader');
        } else {
          cell.setAttribute('role', 'cell');
          if (labels[i]) cell.dataset.label = labels[i];
        }
      });
    }
  }

  function thumb(product) {
    return h('span', { class: 'thumb', 'aria-hidden': 'true' },
      product.image ? h('img', { src: product.image.url, alt: '', width: 48, height: 48, loading: 'lazy', decoding: 'async' }) : initials(product.name));
  }

  function statusBadge(active) {
    return h('span', { class: `status ${active ? 'status--on' : 'status--off'}`, text: active ? 'Ativo' : 'Inativo' });
  }

  function productRow(product) {
    const catName = product.category ? product.category.name : 'Sem categoria';
    const star = h('button', {
      class: 'star', type: 'button', 'aria-pressed': String(Boolean(product.featured)),
      'aria-label': `Destaque: ${product.name}`,
    }, h('span', { class: 'star__glyph', 'aria-hidden': 'true', text: product.featured ? '★' : '☆' }));
    star.addEventListener('click', () => quickUpdate(product, { featured: !product.featured }, star,
      product.featured ? 'Produto removido dos destaques.' : 'Produto marcado como destaque.'));

    const toggle = h('button', {
      class: 'btn btn--ghost btn--sm', type: 'button',
      'aria-label': `${product.active ? 'Desativar' : 'Ativar'} ${product.name}`,
      text: product.active ? 'Desativar' : 'Ativar',
    });
    toggle.addEventListener('click', () => quickUpdate(product, { active: !product.active }, toggle,
      product.active ? 'Produto desativado.' : 'Produto ativado.'));

    return h('tr', null,
      h('td', { class: 'c-thumb' }, thumb(product)),
      h('th', { class: 'c-name', scope: 'row' },
        h('span', { class: 'p-name' },
          h('span', { class: 'p-name__title', text: product.name }),
          h('span', { class: 'p-name__cat', text: catName }))),
      h('td', { class: 'c-cat', text: catName }),
      h('td', { class: `c-price${product.priceCents == null ? ' muted' : ''}`, text: product.priceCents == null ? 'Sem preço' : formatPrice(product.priceCents) }),
      h('td', { class: 'c-status' }, statusBadge(product.active)),
      h('td', { class: 'c-star' }, star),
      h('td', { class: 'c-actions' }, h('div', { class: 'row-actions' },
        h('button', { class: 'btn btn--ghost btn--sm', type: 'button', 'aria-label': `Editar ${product.name}`, text: 'Editar', onclick: () => openProductDrawer(product) }),
        toggle)));
  }

  async function quickUpdate(product, patch, button, successMessage) {
    setBusy(button, true);
    try {
      const updated = await api('PUT', `/api/admin/products/${product.id}`, patch);
      replaceProduct(updated);
      toast(successMessage);
      renderProducts();
      const labels = 'featured' in patch
        ? [`Destaque: ${updated.name}`]
        : [`${updated.active ? 'Desativar' : 'Ativar'} ${updated.name}`];
      const again = $$('#product-list button').find((b) => labels.includes(b.getAttribute('aria-label')));
      (again || productSearch).focus();
    } catch (err) {
      setBusy(button, false);
      if (err.status !== 401) toast(err.message, 'error');
    }
  }

  function replaceProduct(updated) {
    const index = state.products.findIndex((item) => item.id === updated.id);
    if (index >= 0) state.products[index] = updated;
    else state.products.push(updated);
  }

  const searchNow = debounce(() => {
    state.filters.q = productSearch.value;
    renderProducts();
  }, 250);
  productSearch.addEventListener('input', searchNow);
  productSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && productSearch.value) {
      event.preventDefault();
      productSearch.value = '';
      state.filters.q = '';
      renderProducts();
    }
  });
  $('#product-category-filter').addEventListener('change', (event) => {
    state.filters.category = event.target.value;
    renderProducts();
  });
  for (const radio of $$('input[name="product-status"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        state.filters.status = radio.value;
        renderProducts();
      }
    });
  }
  $('#product-new').addEventListener('click', () => openProductDrawer(null));

  /* ---------- Drawer de produto ---------- */

  const drawer = $('#product-dialog');
  const pf = {
    form: $('#product-form'),
    title: $('#product-dialog-title'),
    summary: $('#product-form-error'),
    name: $('#pf-name'),
    category: $('#pf-category'),
    description: $('#pf-description'),
    descCount: $('#pf-description-count'),
    specs: $('#pf-specs'),
    specAdd: $('#pf-spec-add'),
    active: $('#pf-active'),
    featured: $('#pf-featured'),
    order: $('#pf-order'),
    price: $('#pf-price'),
    preview: $('#pf-image-preview'),
    img: $('#pf-image-img'),
    imgInfo: $('#pf-image-info'),
    file: $('#pf-image-file'),
    dropzone: $('#pf-dropzone'),
    imageError: $('#pf-image-error'),
    alt: $('#pf-alt'),
    submit: $('#pf-submit'),
    del: $('#pf-delete'),
    newCatBtn: $('#pf-category-new'),
    newCat: $('#pf-newcat'),
    newCatName: $('#pf-newcat-name'),
    newCatError: $('#pf-newcat-error'),
  };

  const FIELD_INPUTS = {
    name: () => pf.name,
    categoryId: () => pf.category,
    description: () => pf.description,
    specs: () => $('input', pf.specs) || pf.specAdd,
    sortOrder: () => pf.order,
    priceCents: () => pf.price,
    active: () => pf.active,
    featured: () => pf.featured,
    alt: () => pf.alt,
    imageAlt: () => pf.alt,
    image: () => pf.file,
    data: () => pf.file,
  };
  const FIELD_ERRORS = {
    name: 'pf-name-error',
    categoryId: 'pf-category-error',
    description: 'pf-description-error',
    specs: 'pf-specs-error',
    sortOrder: 'pf-order-error',
    priceCents: 'pf-price-error',
    active: 'pf-active-error',
    featured: 'pf-featured-error',
    alt: 'pf-alt-error',
    imageAlt: 'pf-alt-error',
    image: 'pf-image-error',
    data: 'pf-image-error',
  };

  const drawerState = {
    product: null,
    pendingImage: null,
    originalAlt: '',
    saving: false,
  };

  function openProductDrawer(product) {
    drawerState.product = product;
    drawerState.pendingImage = null;
    drawerState.saving = false;
    clearProductErrors();
    hideNewCategory();
    fillCategorySelects();

    pf.name.value = product ? product.name : '';
    pf.category.value = product && product.category ? String(product.category.id) : '';
    pf.description.value = product && product.description ? product.description : '';
    pf.active.checked = product ? Boolean(product.active) : true;
    pf.featured.checked = product ? Boolean(product.featured) : false;
    pf.order.value = product ? String(product.sortOrder) : '0';
    pf.price.value = product && product.priceCents != null
      ? (product.priceCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '';
    drawerState.originalAlt = product && product.image ? product.image.alt || '' : '';
    pf.alt.value = drawerState.originalAlt;
    pf.file.value = '';

    pf.specs.replaceChildren();
    for (const spec of (product && product.specs) || []) addSpecRow(spec, false);
    updateSpecControls();
    updateDescCount();
    setDrawerMode();
    renderImagePreview();

    if (!drawer.open) drawer.showModal();
    toastHost().append(toastBox);
    pf.name.focus();
  }

  function setDrawerMode() {
    const editing = Boolean(drawerState.product);
    pf.title.textContent = editing ? 'Editar produto' : 'Novo produto';
    pf.submit.textContent = editing ? 'Salvar alterações' : 'Criar produto';
    pf.del.hidden = !editing;
  }

  drawer.addEventListener('close', () => {
    drawerState.pendingImage = null;
    pf.img.removeAttribute('src');
    resetToastHostIfIdle();
  });

  for (const btn of $$('[data-close-dialog]', drawer)) {
    btn.addEventListener('click', () => drawer.close());
  }

  drawer.addEventListener('cancel', (event) => {
    if (drawerState.saving) event.preventDefault();
  });

  drawer.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      pf.form.requestSubmit();
    }
  });

  /* Descrição */
  function updateDescCount() {
    const len = pf.description.value.length;
    pf.descCount.textContent = `${len}/2000`;
    pf.descCount.classList.toggle('field__hint--over', len > 1900);
  }
  pf.description.addEventListener('input', updateDescCount);

  /* Especificações */
  function addSpecRow(value, focus) {
    const input = h('input', { class: 'input', type: 'text', maxlength: '160', 'aria-describedby': 'pf-specs-hint' });
    input.value = value || '';
    const up = h('button', { class: 'btn btn--ghost btn--icon btn--sm', type: 'button', text: '↑' });
    const down = h('button', { class: 'btn btn--ghost btn--icon btn--sm', type: 'button', text: '↓' });
    const remove = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: 'Remover' });
    const row = h('li', { class: 'spec' }, input, h('div', { class: 'spec__tools' }, up, down, remove));

    up.addEventListener('click', () => {
      if (row.previousElementSibling) {
        row.previousElementSibling.before(row);
        updateSpecControls();
        up.disabled ? down.focus() : up.focus();
      }
    });
    down.addEventListener('click', () => {
      if (row.nextElementSibling) {
        row.nextElementSibling.after(row);
        updateSpecControls();
        down.disabled ? up.focus() : down.focus();
      }
    });
    remove.addEventListener('click', () => {
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      updateSpecControls();
      (next ? $('input', next) : pf.specAdd).focus();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (pf.specs.children.length < MAX_SPECS) {
          const created = addSpecRow('', false);
          row.after(created);
          updateSpecControls();
          $('input', created).focus();
        }
      }
    });

    pf.specs.append(row);
    if (focus) input.focus();
    return row;
  }

  function updateSpecControls() {
    const rows = Array.from(pf.specs.children);
    rows.forEach((row, i) => {
      const [input] = $$('input', row);
      const [up, down, remove] = $$('button', row);
      const n = i + 1;
      input.setAttribute('aria-label', `Especificação ${n}`);
      up.setAttribute('aria-label', `Mover especificação ${n} para cima`);
      down.setAttribute('aria-label', `Mover especificação ${n} para baixo`);
      remove.setAttribute('aria-label', `Remover especificação ${n}`);
      up.disabled = i === 0;
      down.disabled = i === rows.length - 1;
    });
    pf.specAdd.disabled = rows.length >= MAX_SPECS;
    pf.specAdd.textContent = rows.length >= MAX_SPECS ? 'Limite de 20 especificações' : '+ Adicionar especificação';
  }

  pf.specAdd.addEventListener('click', () => {
    if (pf.specs.children.length >= MAX_SPECS) return;
    addSpecRow('', true);
    updateSpecControls();
  });

  /* Nova categoria inline */
  function hideNewCategory() {
    pf.newCat.hidden = true;
    pf.newCatBtn.setAttribute('aria-expanded', 'false');
    pf.newCatName.value = '';
    pf.newCatError.textContent = '';
    pf.newCatName.removeAttribute('aria-invalid');
  }

  pf.newCatBtn.addEventListener('click', () => {
    const show = pf.newCat.hidden;
    if (!show) {
      hideNewCategory();
      pf.newCatBtn.focus();
      return;
    }
    pf.newCat.hidden = false;
    pf.newCatBtn.setAttribute('aria-expanded', 'true');
    pf.newCatName.focus();
  });

  $('#pf-newcat-cancel').addEventListener('click', () => {
    hideNewCategory();
    pf.newCatBtn.focus();
  });

  async function createInlineCategory() {
    const name = pf.newCatName.value.trim();
    pf.newCatError.textContent = '';
    pf.newCatName.removeAttribute('aria-invalid');
    if (name.length < 2) {
      pf.newCatError.textContent = 'O nome precisa ter pelo menos 2 caracteres.';
      pf.newCatName.setAttribute('aria-invalid', 'true');
      pf.newCatName.focus();
      return;
    }
    const button = $('#pf-newcat-save');
    setBusy(button, true);
    try {
      const sortOrder = state.categories.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;
      const created = await api('POST', '/api/admin/categories', { name, sortOrder: Math.min(sortOrder, 9999) });
      await loadCategories().catch(() => {
        state.categories.push(created);
        fillCategorySelects();
      });
      pf.category.value = String(created.id);
      hideNewCategory();
      toast('Categoria criada.');
      pf.category.focus();
    } catch (err) {
      if (err.status === 401) return;
      pf.newCatError.textContent = (err.fields && err.fields.name) || err.message;
      pf.newCatName.setAttribute('aria-invalid', 'true');
      pf.newCatName.focus();
    } finally {
      setBusy(button, false);
    }
  }

  $('#pf-newcat-save').addEventListener('click', createInlineCategory);
  pf.newCatName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createInlineCategory();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hideNewCategory();
      pf.newCatBtn.focus();
    }
  });

  /* Imagem */
  function readAsDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Não foi possível ler essa imagem. Tente outra.'));
      img.src = src;
    });
  }

  function dataUrlBytes(dataUrl) {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    return Math.floor(base64.length * 3 / 4) - padding;
  }

  async function processImage(file) {
    if (!ACCEPTED_TYPES.includes(file.type)) throw new Error(MSG.unsupported);
    if (file.size > MAX_SOURCE_BYTES) throw new Error(MSG.tooLarge);
    const source = await readAsDataURL(file);
    const img = await loadImage(source);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    let data = canvas.toDataURL('image/webp', IMAGE_QUALITY);
    if (!data.startsWith('data:image/webp')) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      data = canvas.toDataURL('image/jpeg', IMAGE_QUALITY);
    }
    const bytes = dataUrlBytes(data);
    if (bytes > MAX_IMAGE_BYTES) throw new Error(MSG.tooLarge);
    return { data, width, height, bytes };
  }

  function renderImagePreview() {
    const pending = drawerState.pendingImage;
    const current = drawerState.product && drawerState.product.image;
    if (pending) {
      pf.img.src = pending.data;
      pf.imgInfo.textContent = `Nova foto: ${pending.width}×${pending.height} px, ${Math.round(pending.bytes / 1024)} KB. Será enviada ao salvar.`;
    } else if (current) {
      pf.img.src = current.url;
      pf.imgInfo.textContent = 'Foto atual.';
    } else {
      pf.img.removeAttribute('src');
    }
    pf.img.alt = pending || current ? 'Pré-visualização da foto do produto' : '';
    pf.preview.hidden = !(pending || current);
    pf.dropzone.hidden = Boolean(pending || current);
  }

  async function handleFile(file) {
    pf.imageError.textContent = '';
    pf.file.removeAttribute('aria-invalid');
    if (!file) return;
    pf.dropzone.setAttribute('aria-busy', 'true');
    try {
      drawerState.pendingImage = await processImage(file);
      renderImagePreview();
      $('#pf-image-replace').focus();
    } catch (err) {
      pf.imageError.textContent = err.message;
      pf.file.setAttribute('aria-invalid', 'true');
    } finally {
      pf.dropzone.removeAttribute('aria-busy');
      pf.file.value = '';
    }
  }

  pf.file.addEventListener('change', () => handleFile(pf.file.files && pf.file.files[0]));
  pf.dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    pf.dropzone.classList.add('dropzone--over');
  });
  pf.dropzone.addEventListener('dragleave', () => pf.dropzone.classList.remove('dropzone--over'));
  pf.dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    pf.dropzone.classList.remove('dropzone--over');
    handleFile(event.dataTransfer.files && event.dataTransfer.files[0]);
  });

  $('#pf-image-replace').addEventListener('click', () => pf.file.click());

  $('#pf-image-remove').addEventListener('click', async () => {
    pf.imageError.textContent = '';
    if (drawerState.pendingImage) {
      drawerState.pendingImage = null;
      renderImagePreview();
      (pf.preview.hidden ? pf.file : $('#pf-image-replace')).focus();
      return;
    }
    const product = drawerState.product;
    if (!product || !product.image) return;
    const removed = await confirmAction({
      title: 'Remover foto',
      text: `Remover a foto de "${product.name}"? O arquivo será apagado.`,
      okLabel: 'Remover foto',
      action: async () => {
        const updated = await api('DELETE', `/api/admin/products/${product.id}/image`);
        drawerState.product = updated;
        replaceProduct(updated);
      },
    });
    if (removed) {
      pf.alt.value = '';
      drawerState.originalAlt = '';
      renderImagePreview();
      renderProducts();
      toast('Foto removida.');
      pf.file.focus();
    } else if (drawer.open) {
      $('#pf-image-remove').focus();
    }
  });

  /* Validação */
  function clearProductErrors() {
    pf.summary.hidden = true;
    pf.summary.replaceChildren();
    for (const id of new Set(Object.values(FIELD_ERRORS))) $(`#${id}`).textContent = '';
    for (const el of $$('[aria-invalid]', pf.form)) el.removeAttribute('aria-invalid');
  }

  function showProductErrors(fields, fallbackMessage) {
    clearProductErrors();
    const unknown = [];
    let first = null;
    for (const [key, message] of Object.entries(fields || {})) {
      const baseKey = key.split(/[.[]/)[0];
      const errorId = FIELD_ERRORS[baseKey];
      const getInput = FIELD_INPUTS[baseKey];
      if (!errorId || !getInput) {
        unknown.push(`${key}: ${message}`);
        continue;
      }
      const errorEl = $(`#${errorId}`);
      errorEl.textContent = errorEl.textContent ? `${errorEl.textContent} ${message}` : message;
      const input = getInput();
      input.setAttribute('aria-invalid', 'true');
      const described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      if (!described.includes(errorId)) input.setAttribute('aria-describedby', [...described, errorId].join(' '));
      if (!first) first = input;
    }
    if (unknown.length || (!first && fallbackMessage)) {
      pf.summary.hidden = false;
      pf.summary.append(h('p', { text: fallbackMessage || 'Confira os campos abaixo.' }));
      if (unknown.length) pf.summary.append(h('ul', null, unknown.map((text) => h('li', { text }))));
      if (!first) first = pf.summary;
    }
    if (first) first.focus();
  }

  function collectProduct() {
    const specs = $$('input', pf.specs).map((input) => input.value.trim()).filter(Boolean);
    const orderRaw = pf.order.value.trim();
    return {
      name: pf.name.value.trim(),
      categoryId: pf.category.value ? Number(pf.category.value) : null,
      description: pf.description.value.trim() || null,
      specs: specs.length ? specs : null,
      featured: pf.featured.checked,
      active: pf.active.checked,
      sortOrder: orderRaw === '' ? 0 : Number(orderRaw),
      priceCents: parsePrice(pf.price.value),
    };
  }

  function validateProduct(body) {
    const errors = {};
    if (body.name.length < 2 || body.name.length > 120) errors.name = 'O nome precisa ter de 2 a 120 caracteres.';
    if (body.description && body.description.length > 2000) errors.description = 'A descrição pode ter até 2000 caracteres.';
    if (body.specs && body.specs.length > MAX_SPECS) errors.specs = 'Use no máximo 20 especificações.';
    if (body.specs && body.specs.some((s) => s.length > 160)) errors.specs = 'Cada especificação pode ter até 160 caracteres.';
    if (!Number.isInteger(body.sortOrder) || body.sortOrder < 0 || body.sortOrder > 9999) errors.sortOrder = 'Use um número inteiro de 0 a 9999.';
    if (Number.isNaN(body.priceCents)) errors.priceCents = 'Use um valor como 235, 235,00 ou 1.234,50.';
    else if (body.priceCents != null && body.priceCents > 100000000) errors.priceCents = 'O preço pode ser de no máximo R$ 1.000.000,00.';
    if (pf.alt.value.trim().length > 200) errors.alt = 'O texto alternativo pode ter até 200 caracteres.';
    return errors;
  }

  pf.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (drawerState.saving) return;
    const body = collectProduct();
    const localErrors = validateProduct(body);
    if (Object.keys(localErrors).length) {
      showProductErrors(localErrors);
      return;
    }
    clearProductErrors();

    const editing = Boolean(drawerState.product);
    const alt = pf.alt.value.trim();
    const hadNewImage = Boolean(drawerState.pendingImage);
    if (editing && !hadNewImage && drawerState.product.image && alt !== drawerState.originalAlt) body.imageAlt = alt;
    drawerState.saving = true;
    pf.form.setAttribute('aria-busy', 'true');
    setBusy(pf.submit, true, editing ? 'Salvando…' : 'Criando…');

    let saved;
    try {
      saved = editing
        ? await api('PUT', `/api/admin/products/${drawerState.product.id}`, body)
        : await api('POST', '/api/admin/products', body);
    } catch (err) {
      finishSaving();
      if (err.status === 401) return;
      if (editing && err.fields && err.fields.imageAlt) await refreshDrawerProduct();
      if (err.fields) showProductErrors(err.fields, err.message);
      else showProductErrors(null, err.message);
      return;
    }
    replaceProduct(saved);
    drawerState.product = saved;

    try {
      if (hadNewImage) {
        saved = await api('POST', `/api/admin/products/${saved.id}/image`, { data: drawerState.pendingImage.data, alt });
        replaceProduct(saved);
        drawerState.product = saved;
        drawerState.pendingImage = null;
      }
    } catch (err) {
      finishSaving();
      if (err.status === 401) return;
      setDrawerMode();
      renderImagePreview();
      renderProducts();
      pf.imageError.textContent = err.message;
      toast(`Produto salvo, mas a foto não foi enviada: ${err.message}`, 'error');
      pf.file.setAttribute('aria-invalid', 'true');
      ($('#pf-image-replace').offsetParent ? $('#pf-image-replace') : pf.file).focus();
      return;
    }

    finishSaving();
    drawer.close();
    renderProducts();
    if (!editing) toast('Produto criado.');
    else toast(hadNewImage ? 'Alterações salvas. Foto atualizada.' : 'Alterações salvas.');
  });

  /** Recarrega o produto aberto no drawer (ex.: a foto foi removida em outra aba). */
  async function refreshDrawerProduct() {
    try {
      const fresh = await api('GET', `/api/admin/products/${drawerState.product.id}`);
      drawerState.product = fresh;
      drawerState.originalAlt = fresh.image ? fresh.image.alt || '' : '';
      replaceProduct(fresh);
      renderImagePreview();
      renderProducts();
    } catch {
      /* Mantém o drawer como está; o erro do campo já orienta. */
    }
  }

  function finishSaving() {
    drawerState.saving = false;
    pf.form.removeAttribute('aria-busy');
    setBusy(pf.submit, false);
  }

  /* Excluir produto */
  pf.del.addEventListener('click', async () => {
    const product = drawerState.product;
    if (!product) return;
    const deleted = await confirmAction({
      title: 'Excluir produto',
      text: `Excluir '${product.name}'? A foto também será apagada. Essa ação não pode ser desfeita.`,
      okLabel: 'Excluir produto',
      action: () => api('DELETE', `/api/admin/products/${product.id}`),
    });
    if (deleted) {
      state.products = state.products.filter((item) => item.id !== product.id);
      drawer.close();
      renderProducts();
      toast('Produto excluído.');
      productSearch.focus();
    } else if (drawer.open) {
      pf.del.focus();
    }
  });

  /* ---------- 5. Categorias ---------- */

  const categoryList = $('#category-list');
  const categoryForm = $('#category-form');
  const categoryName = $('#category-name');
  const categoryOrder = $('#category-order');

  async function enterCategories(params) {
    state.categoryFilterEmpty = params.get('vazias') === '1';
    await refreshCategories();
  }

  async function refreshCategories() {
    categoryList.setAttribute('aria-busy', 'true');
    categoryList.replaceChildren(h('p', { class: 'sr-only', text: 'Carregando categorias…' }),
      h('div', { class: 'skeleton-list', 'aria-hidden': 'true' }, Array.from({ length: 3 }, () => h('span', { class: 'skeleton skeleton--row' }))));
    try {
      await loadCategories();
      categoryList.removeAttribute('aria-busy');
      renderCategories();
    } catch (err) {
      if (err.status === 401) return;
      categoryList.removeAttribute('aria-busy');
      categoryList.replaceChildren(errorState(
        err.status === 0 ? `Não foi possível carregar as categorias. ${MSG.network}` : 'Não foi possível carregar as categorias.',
        refreshCategories));
    }
  }

  function renderCategories() {
    const chips = $('#category-chips');
    chips.replaceChildren();
    if (state.categoryFilterEmpty) {
      chips.append(h('span', { class: 'chip' }, 'Só categorias vazias',
        h('button', {
          class: 'btn btn--icon btn--sm', type: 'button', 'aria-label': 'Remover filtro: só categorias vazias', text: '✕',
          onclick: () => { state.categoryFilterEmpty = false; renderCategories(); },
        })));
    }

    if (!state.categories.length) {
      categoryList.replaceChildren(h('div', { class: 'state' },
        h('p', { class: 'state__text', text: 'Nenhuma categoria ainda. Crie a primeira, por exemplo o tipo de produto que a loja vende.' })));
      return;
    }
    const list = state.categoryFilterEmpty ? state.categories.filter((c) => !c.productCount) : state.categories;
    if (!list.length) {
      categoryList.replaceChildren(h('div', { class: 'state' },
        h('p', { class: 'state__title', text: 'Nenhuma categoria vazia.' }),
        h('button', { class: 'btn btn--ghost', type: 'button', text: 'Mostrar todas', onclick: () => { state.categoryFilterEmpty = false; renderCategories(); } })));
      return;
    }
    const table = h('table', { class: 'table table--cards cat-table' },
      h('caption', { class: 'sr-only', text: 'Categorias cadastradas' }),
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: 'Nome' }),
        h('th', { scope: 'col', text: 'Produtos' }),
        h('th', { scope: 'col', text: 'Ordem' }),
        h('th', { scope: 'col' }, h('span', { class: 'sr-only', text: 'Ações' })))),
      h('tbody', null, list.map(categoryRow)));
    applyTableRoles(table);
    categoryList.replaceChildren(table);
  }

  function categoryRow(cat) {
    const count = cat.productCount || 0;
    const active = cat.activeProductCount || 0;
    const nameCell = h('th', { class: 'c-name', scope: 'row', text: cat.name });
    const orderCell = h('td', { class: 'c-order', text: String(cat.sortOrder) });
    const renameBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', 'aria-label': `Renomear ${cat.name}`, text: 'Renomear' });
    const deleteBtn = h('button', { class: 'btn btn--danger-ghost btn--sm', type: 'button', 'aria-label': `Excluir ${cat.name}`, text: 'Excluir' });
    const row = h('tr', null,
      nameCell,
      h('td', { class: 'c-count', text: `${count} (${active} ${active === 1 ? 'ativo' : 'ativos'})` }),
      orderCell,
      h('td', { class: 'c-actions' }, h('div', { class: 'row-actions' }, renameBtn, deleteBtn)));

    renameBtn.addEventListener('click', () => startRename(cat, nameCell, renameBtn));
    deleteBtn.addEventListener('click', async () => {
      const deleted = count
        ? await confirmAction({
          title: 'Não é possível excluir',
          text: `A categoria '${cat.name}' ainda tem ${plural(count, 'produto', 'produtos')}. Para excluí-la, mova os produtos para outra categoria ou exclua-os antes.`,
          infoOnly: true,
        })
        : await confirmAction({
          title: 'Excluir categoria',
          text: `Excluir a categoria '${cat.name}'? Essa ação não pode ser desfeita.`,
          okLabel: 'Excluir categoria',
          action: () => api('DELETE', `/api/admin/categories/${cat.id}`),
        });
      if (deleted) {
        state.categories = state.categories.filter((c) => c.id !== cat.id);
        fillCategorySelects();
        renderCategories();
        toast('Categoria excluída.');
        categoryName.focus();
      } else if (deleteBtn.isConnected) {
        deleteBtn.focus();
      }
    });
    return row;
  }

  function startRename(cat, cell, renameBtn) {
    const nameInput = h('input', { class: 'input', type: 'text', maxlength: '120', 'aria-label': `Novo nome de ${cat.name}` });
    nameInput.value = cat.name;
    const orderInput = h('input', { class: 'input rename__order', type: 'number', min: '0', max: '9999', step: '1', inputmode: 'numeric', 'aria-label': `Ordem de ${cat.name}` });
    orderInput.value = String(cat.sortOrder);
    const error = h('p', { class: 'field__error', role: 'alert' });
    const hint = h('p', { class: 'field__hint', text: 'Enter salva, Esc cancela.' });
    const wrap = h('div', { class: 'rename' }, h('div', { class: 'rename__fields' }, nameInput, orderInput), hint, error);
    cell.replaceChildren(wrap);
    renameBtn.disabled = true;

    let busy = false;
    const cancel = () => {
      renderCategories();
      const again = $$('#category-list button').find((b) => b.getAttribute('aria-label') === `Renomear ${cat.name}`);
      if (again) again.focus();
    };
    const save = async () => {
      if (busy) return;
      const name = nameInput.value.trim();
      const sortOrder = Number(orderInput.value.trim() || '0');
      error.textContent = '';
      nameInput.removeAttribute('aria-invalid');
      orderInput.removeAttribute('aria-invalid');
      if (name.length < 2 || name.length > 120) {
        error.textContent = 'O nome precisa ter de 2 a 120 caracteres.';
        nameInput.setAttribute('aria-invalid', 'true');
        nameInput.focus();
        return;
      }
      if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) {
        error.textContent = 'A ordem precisa ser um número inteiro de 0 a 9999.';
        orderInput.setAttribute('aria-invalid', 'true');
        orderInput.focus();
        return;
      }
      if (name === cat.name && sortOrder === cat.sortOrder) {
        cancel();
        return;
      }
      busy = true;
      wrap.setAttribute('aria-busy', 'true');
      try {
        const updated = await api('PUT', `/api/admin/categories/${cat.id}`, { name, sortOrder });
        await loadCategories().catch(() => {
          Object.assign(cat, updated);
        });
        renderCategories();
        toast(name !== cat.name ? 'Categoria renomeada.' : 'Alterações salvas.');
        const again = $$('#category-list button').find((b) => b.getAttribute('aria-label') === `Renomear ${updated.name || name}`);
        if (again) again.focus();
      } catch (err) {
        busy = false;
        wrap.removeAttribute('aria-busy');
        if (err.status === 401) return;
        const fields = err.fields || {};
        error.textContent = fields.name || fields.sortOrder || err.message;
        const target = fields.sortOrder && !fields.name ? orderInput : nameInput;
        target.setAttribute('aria-invalid', 'true');
        target.focus();
      }
    };
    for (const input of [nameInput, orderInput]) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          cancel();
        }
      });
    }
    nameInput.focus();
    nameInput.select();
  }

  function setCategoryFieldError(input, errorId, message) {
    $(`#${errorId}`).textContent = message || '';
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  categoryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = categoryName.value.trim();
    const orderRaw = categoryOrder.value.trim();
    const sortOrder = orderRaw === '' ? 0 : Number(orderRaw);
    $('#category-form-error').textContent = '';
    setCategoryFieldError(categoryName, 'category-name-error', '');
    setCategoryFieldError(categoryOrder, 'category-order-error', '');

    if (name.length < 2 || name.length > 120) {
      setCategoryFieldError(categoryName, 'category-name-error', 'O nome precisa ter de 2 a 120 caracteres.');
      categoryName.focus();
      return;
    }
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) {
      setCategoryFieldError(categoryOrder, 'category-order-error', 'Use um número inteiro de 0 a 9999.');
      categoryOrder.focus();
      return;
    }

    const button = $('#category-submit');
    setBusy(button, true, 'Adicionando…');
    categoryForm.setAttribute('aria-busy', 'true');
    try {
      await api('POST', '/api/admin/categories', { name, sortOrder });
      categoryName.value = '';
      categoryOrder.value = '0';
      toast('Categoria criada.');
      await refreshCategories();
      categoryName.focus();
    } catch (err) {
      if (err.status === 401) return;
      const fields = err.fields || {};
      if (fields.name) setCategoryFieldError(categoryName, 'category-name-error', fields.name);
      if (fields.sortOrder) setCategoryFieldError(categoryOrder, 'category-order-error', fields.sortOrder);
      const known = ['name', 'sortOrder'];
      const unknown = Object.entries(fields).filter(([k]) => !known.includes(k)).map(([k, v]) => `${k}: ${v}`);
      if (!fields.name && !fields.sortOrder) $('#category-form-error').textContent = [err.message, ...unknown].join(' ');
      else if (unknown.length) $('#category-form-error').textContent = unknown.join(' ');
      (fields.sortOrder && !fields.name ? categoryOrder : categoryName).focus();
    } finally {
      setBusy(button, false);
      categoryForm.removeAttribute('aria-busy');
    }
  });

  /* ---------- 6. Avaliações ---------- */

  const reviewList = $('#review-list');
  const reviewCount = $('#review-count');
  const reviewMoreWrap = $('#review-more-wrap');
  const reviewMore = $('#review-more');
  let reviewsRequest = 0;

  async function enterReviews() {
    await loadReviews();
  }

  /** Primeira página. Conteúdo de visitantes: só textContent (via h({ text })). */
  async function loadReviews() {
    const request = ++reviewsRequest;
    state.reviewsLoaded = false;
    reviewList.setAttribute('aria-busy', 'true');
    reviewCount.textContent = '';
    reviewMoreWrap.hidden = true;
    reviewList.replaceChildren(h('p', { class: 'sr-only', text: 'Carregando avaliações…' }),
      h('div', { class: 'skeleton-list', 'aria-hidden': 'true' }, Array.from({ length: 3 }, () => h('span', { class: 'skeleton skeleton--review' }))));
    try {
      const data = await api('GET', `/api/admin/reviews?limit=${REVIEWS_PAGE}&offset=0`);
      if (request !== reviewsRequest) return;
      state.reviews = data.reviews || [];
      state.reviewsTotal = Number.isFinite(data.total) ? data.total : state.reviews.length;
      state.reviewsLoaded = true;
      reviewList.removeAttribute('aria-busy');
      renderReviews();
    } catch (err) {
      if (request !== reviewsRequest || err.status === 401) return;
      reviewList.removeAttribute('aria-busy');
      reviewList.replaceChildren(errorState(
        err.status === 0 ? `Não foi possível carregar as avaliações. ${MSG.network}` : 'Não foi possível carregar as avaliações.',
        loadReviews));
    }
  }

  reviewMore.addEventListener('click', async () => {
    const request = reviewsRequest;
    setBusy(reviewMore, true, 'Carregando…');
    try {
      const data = await api('GET', `/api/admin/reviews?limit=${REVIEWS_PAGE}&offset=${state.reviews.length}`);
      if (request !== reviewsRequest) return;
      const known = new Set(state.reviews.map((item) => item.id));
      const added = (data.reviews || []).filter((item) => !known.has(item.id));
      state.reviews.push(...added);
      if (Number.isFinite(data.total)) state.reviewsTotal = data.total;
      if (!added.length) state.reviewsTotal = state.reviews.length;
      setBusy(reviewMore, false);
      renderReviews();
      const first = added.length && reviewElement(added[0].id);
      if (first) $('.review__author', first).focus();
      else $('#view-avaliacoes .page-title').focus();
    } catch (err) {
      setBusy(reviewMore, false);
      if (err.status !== 401) toast(err.message, 'error');
    }
  });

  function reviewElement(id) {
    return $$('#review-list [data-review-id]').find((el) => el.dataset.reviewId === String(id)) || null;
  }

  function updateReviewCount() {
    const total = state.reviewsTotal;
    const shown = state.reviews.length;
    reviewCount.textContent = !total ? '' : shown < total
      ? `${plural(total, 'avaliação', 'avaliações')}, mostrando ${shown}`
      : plural(total, 'avaliação', 'avaliações');
    reviewMoreWrap.hidden = shown >= total;
  }

  function renderReviews() {
    if (!state.reviewsLoaded) return;
    updateReviewCount();
    if (!state.reviews.length) {
      reviewList.replaceChildren(h('div', { class: 'state' },
        h('p', { class: 'state__title', text: 'Nenhuma avaliação recebida ainda.' }),
        h('p', { class: 'state__text', text: 'As avaliações enviadas pelos clientes no site aparecem aqui.' })));
      return;
    }
    reviewList.replaceChildren(h('ul', { class: 'reviews', 'aria-label': 'Avaliações recebidas' }, state.reviews.map(reviewItem)));
  }

  function ratingStars(value) {
    const n = Math.min(5, Math.max(0, Math.round(Number(value) || 0)));
    return h('span', { class: 'rating' },
      h('span', { class: 'rating__stars', 'aria-hidden': 'true' },
        h('span', { class: 'rating__on', text: '★'.repeat(n) }),
        h('span', { class: 'rating__off', text: '★'.repeat(5 - n) })),
      h('span', { class: 'sr-only', text: `${n} de 5` }));
  }

  /** Só caminhos locais de upload viram src/href (o JSON vem do servidor, mas a URL nasce de envio público). */
  function safeImageUrl(url) {
    return typeof url === 'string' && /^\/uploads\/[A-Za-z0-9/_.-]+$/.test(url) && !url.includes('..') ? url : null;
  }

  function reviewItem(review) {
    const author = String(review.author || '');
    const product = review.product || {};
    const deletedProduct = product.id == null;
    const images = (review.images || []).map((img) => img && safeImageUrl(img.url)).filter(Boolean);

    const deleteBtn = h('button', { class: 'btn btn--danger-ghost btn--sm', type: 'button', 'aria-label': `Excluir avaliação de ${author}`, text: 'Excluir' });
    deleteBtn.addEventListener('click', () => deleteReview(review, deleteBtn));

    const photos = images.length
      ? h('ul', { class: 'review__photos', 'aria-label': 'Fotos enviadas' }, images.map((url, i) => h('li', null,
        h('a', { class: 'review__photo', href: url, target: '_blank', rel: 'noopener' },
          h('img', { src: url, alt: '', width: 64, height: 64, loading: 'lazy', decoding: 'async' }),
          h('span', { class: 'sr-only', text: `Foto ${i + 1} de ${images.length} enviada por ${author} (abre em nova aba)` })))))
      : null;

    return h('li', { class: 'review card', 'data-review-id': String(review.id) },
      h('div', { class: 'review__head' },
        h('h2', { class: 'review__author', tabindex: '-1', text: author }),
        ratingStars(review.rating)),
      h('p', { class: 'review__product' },
        h('span', { class: 'sr-only', text: 'Produto: ' }),
        h('span', { text: product.name || 'Produto sem nome' }),
        deletedProduct ? h('span', { class: 'muted', text: ' (produto excluído)' }) : null),
      review.comment
        ? h('p', { class: 'review__comment', text: review.comment })
        : h('p', { class: 'review__comment review__comment--empty', text: 'sem comentário' }),
      photos,
      h('div', { class: 'review__foot' },
        h('time', { class: 'review__date', datetime: review.createdAt || null, text: formatDate(review.createdAt) }),
        deleteBtn));
  }

  async function deleteReview(review, button) {
    if (button.disabled) return;
    const author = String(review.author || '');
    let alreadyGone = false;
    setBusy(button, true);
    const deleted = await confirmAction({
      title: 'Excluir avaliação',
      text: `Excluir a avaliação de "${author}"? A exclusão é permanente: a avaliação some do site e as fotos enviadas são apagadas.`,
      okLabel: 'Excluir avaliação',
      action: async () => {
        try {
          await api('DELETE', `/api/admin/reviews/${review.id}`);
        } catch (err) {
          if (!(err instanceof ApiError) || err.status !== 404) throw err;
          alreadyGone = true;
        }
      },
    });
    if (!deleted) {
      if (button.isConnected) {
        setBusy(button, false);
        button.focus();
      }
      return;
    }

    const index = state.reviews.findIndex((item) => item.id === review.id);
    const items = $$('#review-list [data-review-id]');
    const neighbor = items[index + 1] || items[index - 1];
    const neighborId = neighbor ? neighbor.dataset.reviewId : null;
    if (index >= 0) state.reviews.splice(index, 1);
    state.reviewsTotal = Math.max(state.reviews.length, state.reviewsTotal - 1);
    renderReviews();
    toast(alreadyGone ? 'Essa avaliação já tinha sido excluída.' : 'Avaliação excluída.');

    const next = neighborId && reviewElement(neighborId);
    if (next) $('.btn--danger-ghost', next).focus();
    else $('#view-avaliacoes .page-title').focus();
  }

  /* ---------- Atalhos de teclado ---------- */

  document.addEventListener('keydown', (event) => {
    if (!state.user || appView.hidden) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if ($$('dialog[open]').length || isTyping(event.target)) return;
    if (event.key === '/') {
      event.preventDefault();
      if (state.route !== 'produtos') location.hash = '#/produtos';
      setTimeout(() => productSearch.focus(), 0);
    } else if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      if (state.route === 'produtos' && state.productsLoaded) openProductDrawer(null);
      else location.hash = '#/produtos?novo=1';
    }
  });

  /* ---------- Início ---------- */

  checkSession();
})();
