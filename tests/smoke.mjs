// Smoke test com jsdom (devDependency do projeto; `npm install` instala). Para usar outro jsdom, defina JSDOM_PATH=<pasta com node_modules/jsdom>.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
import { test } from "node:test";
import assert from "node:assert/strict";
const require = createRequire(path.join(process.env.JSDOM_PATH || root, "x.js"));
const { JSDOM, VirtualConsole } = require("jsdom");
let pass = 0, fail = 0;
const t = (name, ok, extra = "") => { (ok ? pass++ : fail++); console.log((ok ? "PASSOU " : "FALHOU ") + name + (ok ? "" : "  -> " + extra)); };
const rd = (f) => fs.readFileSync(path.join(root, "public", f), "utf8");

function load(products, configPatch, fetchImpl) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (m) => errors.push(String(m)));
  vc.on("warn", (m) => errors.push(String(m)));
  const dom = new JSDOM(rd("index.html"), { runScripts: "outside-only", url: "http://localhost:8090/", virtualConsole: vc });
  const w = dom.window;
  w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  w.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  if (fetchImpl) w.fetch = fetchImpl;
  w.eval(rd("js/config.js"));
  if (configPatch) w.eval(configPatch);
  w.eval(products ? "window.JAMPA_PRODUCTS=" + JSON.stringify(products) + ";" : rd("js/products.js"));
  try { w.eval(rd("js/main.js")); } catch (e) { errors.push("main.js: " + e.message); }
  return { w, d: w.document, errors };
}

// ---- estado padrao
{
  const { d, errors } = load();
  t("sem erros de script", errors.length === 0, errors.join(" | "));
  const ids = new Set([...d.querySelectorAll("[id]")].map((e) => e.id));
  const bad = [...d.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute("href").slice(1)).filter((h) => h && !ids.has(h));
  t("ancoras apontam para ids existentes", bad.length === 0, bad.join(","));
  console.log("-- mensagens wa.me por link");
  let allOk = true;
  d.querySelectorAll('a[href*="wa.me"]').forEach((a) => {
    const u = a.href;
    const okBase = /^https:\/\/wa\.me\/(5583987030318(\?text=.+)?|c\/5583987030318)$/.test(u);
    const okAttr = a.target === "_blank" && /noopener/.test(a.rel);
    if (!okBase || !okAttr) { allOk = false; console.log("  ruim:", u, a.target, a.rel); }
    const m = u.split("?text=")[1];
    console.log("  [" + (a.dataset.wa || (a.closest("[data-faq]") ? "faq" : a.closest("[data-catalog-results]") ? "catalogo" : a.closest("[data-reviews]") ? "avaliacoes" : "catalogo-link")) + "] " + (m ? decodeURIComponent(m) : "(sem texto)"));
  });
  t("todos wa.me validos com _blank + noopener", allOk);
  t("catalogo vazio visivel", !!d.querySelector(".catalog-state--empty"));
  t("um unico h1", d.querySelectorAll("h1").length === 1);
  const cta = d.querySelector("#cta-titulo").textContent;
  t("titulo CTA final sem texto duplicado/corrompido", !/Acenda.*Acenda|nbsp;/.test(cta), JSON.stringify(cta));
  t("titulo CTA final = 'Acenda o farol da noite.'", cta.replace(/ /g, " ") === "Acenda o farol da noite.", JSON.stringify(cta));
  t("avaliacoes com titulo neutro e estado vazio", d.querySelector("#avaliacoes-titulo").textContent === "Avaliações de clientes" && /primeiras avaliações/.test(d.querySelector("[data-reviews]").textContent));
  {
    const box = d.querySelector("[data-reviews]");
    const a = box.querySelector(".reviews-empty a");
    const esperado = "https://wa.me/5583987030318?text=" + encodeURIComponent(d.defaultView.JAMPA_CONFIG.messages.review);
    t("avaliacoes vazio: botao WhatsApp com mensagem pronta e contexto reviews", !!a && a.href === esperado && a.getAttribute("data-wa-context") === "reviews" && a.target === "_blank" && /noopener/.test(a.rel) && /avaliação/.test(a.textContent), a ? a.href : "sem link");
    t("avaliacoes vazio: passo a passo com 3 itens", box.querySelectorAll(".reviews-steps li").length === 3);
    t("avaliacoes sem fetch (API indisponivel): formulario nao e oferecido", !box.querySelector("button") && !d.querySelector("[data-review-dialog]").hasAttribute("open") && !("reviews" in d.defaultView.JAMPA_CONFIG));
    t("avaliacoes vazio: sem estrelas, notas nem cards", !box.querySelector(".review,.review__rating") && !/[★☆]|\bnota\b/i.test(box.textContent), box.textContent);
  }
  t("secao Como funciona com 3 passos", d.querySelectorAll("#como-funciona .step").length === 3);
  t("paineis do FAQ sem role=region", d.querySelectorAll('.faq-a[role="region"]').length === 0);
  t("JampaCatalog.render exposto", typeof d.defaultView.JampaCatalog?.render === "function");
  t("slogan no header e no footer", [...d.querySelectorAll(".brand-tag")].map((e) => e.textContent).join("|") === "Iluminação automotiva|Iluminação automotiva");
  t("sem bolinhas decorativas (fita LED, pontos dos rótulos, halo do logo)", !d.querySelector(".led-strip,.k-label__dot,.brand-halo,.brand-dot,.hero-place,.final-cta__glow"));
  t("hero: foto com fetchpriority e sem tinta enquanto nao carrega", d.querySelector('[data-hero-photo] img[fetchpriority="high"][srcset]') !== null && !d.querySelector("[data-hero]").classList.contains("has-photo") && !!d.querySelector('link[rel="preload"][as="image"][imagesrcset]'));
  t("sem faixa de confianca", !d.querySelector(".trust"));
  // encontre o LED do seu veiculo
  {
    const form = d.querySelector("[data-finder]");
    let aberto = null;
    d.addEventListener("click", (e) => { const a = e.target.closest && e.target.closest("a"); if (a && /wa\.me/.test(a.href)) { aberto = a; e.preventDefault(); } }, true);
    form.dispatchEvent(new d.defaultView.Event("submit", { cancelable: true }));
    const invalidos = [...form.querySelectorAll('[aria-invalid="true"]')].map((e) => e.id);
    t("finder: valida campos vazios com mensagens", invalidos.join(",") === "finder-modelo,finder-ano,finder-local" && !d.getElementById("finder-ano-erro").hidden && d.activeElement.id === "finder-modelo" && aberto === null, invalidos.join(","));
    d.getElementById("finder-modelo").value = "Fiat Uno";
    d.getElementById("finder-ano").value = "1949";
    d.getElementById("finder-local").value = "Farol baixo";
    form.dispatchEvent(new d.defaultView.Event("submit", { cancelable: true }));
    t("finder: ano fora de 1950-2027 bloqueia", aberto === null && d.getElementById("finder-ano").getAttribute("aria-invalid") === "true");
    d.getElementById("finder-ano").value = "2015";
    form.dispatchEvent(new d.defaultView.Event("submit", { cancelable: true }));
    const msg = aberto ? decodeURIComponent(aberto.href.split("?text=")[1]) : "";
    t("finder: abre WhatsApp com mensagem montada e contexto catalog", msg === "Olá! Quero saber qual LED serve no meu veículo: Carro — Fiat Uno 2015 — Farol baixo." && aberto.getAttribute("data-wa-context") === "catalog" && aberto.target === "_blank", msg);
  }
  t("sobre sem dados: numeros, estrada e faixas escondidos", ["[data-about-stats]", "[data-about-road]", "[data-about-lanes]"].every((s) => d.querySelector(s).hidden));
  t("sobre: CTA btn-beam com data-wa=about", !!d.querySelector('a.btn-beam[data-wa="about"][data-wa-context="about"]'));
  const hs = [...d.querySelectorAll("h1,h2,h3")].map((h) => +h.tagName[1]);
  t("hierarquia de headings sem saltos", hs.every((n, i) => i === 0 || n - hs[i - 1] <= 1), hs.join(""));
  const f = d.querySelectorAll(".faq-q");
  t("FAQ com 6 perguntas", f.length === 6);
  f[0].click();
  t("FAQ abre: aria-expanded=true e painel visivel", f[0].getAttribute("aria-expanded") === "true" && !d.getElementById("faq-resposta-1").hidden);
  f[0].click();
  t("FAQ fecha: aria-expanded=false", f[0].getAttribute("aria-expanded") === "false");
  const noName = [...d.querySelectorAll("button")].filter((b) => !b.textContent.trim() && !b.getAttribute("aria-label"));
  t("botoes com nome acessivel", noName.length === 0);
  // sem rótulos de temperatura de cor (ex.: 3000K, 6000K) na página
  t("sem seletor de cor nem numeros em K", !d.querySelector(".kelvin-option, .k-label__temp") && !/d{4}K/.test(d.body.textContent.replace(/Lâmpada Farol H7 6000K/g, "")), "ainda há texto em K");
  // menu
  const tg = d.querySelector("[data-nav-toggle]");
  tg.click();
  t("menu abre", tg.getAttribute("aria-expanded") === "true" && d.body.classList.contains("menu-open"));
  d.dispatchEvent(new (d.defaultView.KeyboardEvent)("keydown", { key: "Escape", bubbles: true }));
  t("Esc fecha menu e devolve foco", tg.getAttribute("aria-expanded") === "false" && d.activeElement === tg);
}
// ---- produtos injetados
{
  const P = [
    { id: "a", name: "Lâmpada Farol H7 6000K", category: "Faróis", description: "Luz branca fria", specs: ["12V", "6000K"], image: null, imageAlt: "", priceCents: 123450 },
    { id: "b", name: "Fita LED Interior", category: "Interior", description: null, specs: null, image: "assets/x.jpg", imageAlt: "Fita" },
    { id: "c", name: "Kit Moto", category: "Faróis", description: null, specs: [], image: null }
  ];
  const { d, w, errors } = load(P);
  t("catalogo c/ produtos sem erros", errors.length === 0, errors.join("|"));
  t("sem featured: todos na grade de cards, sem destaque", d.querySelectorAll(".product-feature").length === 0 && d.querySelectorAll(".product-grid .product-card").length === 3);
  t("card: CTA 'Consultar no WhatsApp'", d.querySelector(".product-card .product-cta").textContent.trim() === "Consultar no WhatsApp");
  t("chips: Todos + 2 categorias", d.querySelectorAll(".chip").length === 3);
  const cta = d.querySelector(".product-card .product-cta").href;
  t("msg do produto", decodeURIComponent(cta.split("?text=")[1]) === "Olá! Encontrei o produto Lâmpada Farol H7 6000K no site da JampaLeds e gostaria de saber mais informações sobre ele.", cta);
  const prices = [...d.querySelectorAll(".product-price")].map((e) => e.textContent.replace(/\s/g, " "));
  t("preco formatado em BRL so quando priceCents existe", prices.length === 1 && prices[0] === "R$ 1.234,50", JSON.stringify(prices));
  const stats = [...d.querySelectorAll(".about-stat")].map((e) => e.querySelector("dt").textContent + "=" + e.querySelector(".sr-only").textContent.replace(/\s/g, " "));
  t("sobre: numeros vindos do catalogo", stats.join("|") === "Produtos=3|Categorias=2|A partir de=R$ 1.234,50", stats.join("|"));
  t("sobre: estrada so com produtos com foto (+ copia inert)", d.querySelectorAll(".about-road__list:not([aria-hidden]) li").length === 1 && d.querySelector(".about-road__list[aria-hidden]").hasAttribute("inert"));
  const lanes = [...d.querySelectorAll(".lane-card")].map((a) => a.dataset.category + ":" + a.querySelector(".lane-card__count").textContent + ":" + (a.querySelector(".lane-card__price")?.textContent.replace(/\s/g, " ") || "-"));
  t("sobre: um card por categoria com contagem e preco minimo", lanes.join(",") === "farois:2 produtos:a partir de R$ 1.234,50,interior:1 produto:-", lanes.join(","));
  const capaInterior = d.querySelector('.lane-card[data-category="interior"] img');
  t("card de categoria: foto real com lazy e alt", !!capaInterior && capaInterior.getAttribute("src") === "assets/x.jpg" && capaInterior.getAttribute("loading") === "lazy" && capaInterior.alt === "Fita");
  t("card de categoria sem foto: placeholder", !!d.querySelector('.lane-card[data-category="farois"] .product-placeholder'));
  capaInterior.dispatchEvent(new w.Event("error"));
  t("card de categoria: foto que falha vira placeholder", !d.querySelector('.lane-card[data-category="interior"] img') && !!d.querySelector('.lane-card[data-category="interior"] .product-placeholder'));
  t("card de categoria: link acessivel para #catalogo", [...d.querySelectorAll(".lane-card")].every((a) => a.getAttribute("href") === "#catalogo" && a.getAttribute("aria-labelledby").split(" ").every((id) => d.getElementById(id))));
  d.querySelectorAll(".lane-card")[1].click();
  t("card de categoria filtra o catalogo, ativa o chip e atualiza a contagem", d.querySelectorAll(".product-feature,.product-card").length === 1 && d.querySelector('.chip[data-category="interior"]').getAttribute("aria-pressed") === "true" && d.querySelector(".chip").getAttribute("aria-pressed") === "false" && d.querySelector("[data-catalog-status]").textContent === "1 produto encontrado.", d.querySelector("[data-catalog-status]").textContent);
  d.querySelectorAll(".lane-card")[0].click();
  t("card de categoria troca o filtro", d.querySelectorAll(".product-feature,.product-card").length === 2 && d.querySelector('.chip[data-category="farois"]').getAttribute("aria-pressed") === "true" && d.querySelector("[data-catalog-status]").textContent === "2 produtos encontrados.");
  d.querySelector(".about-road__item").click();
  t("item da estrada busca pelo nome", d.querySelector("[data-catalog-search]").value === "Fita LED Interior" && d.querySelectorAll(".product-feature,.product-card").length === 1 && d.querySelector(".chip").getAttribute("aria-pressed") === "true");
  w.JampaCatalog.search("");
  t("produto sem imagem -> placeholder", d.querySelectorAll(".product-placeholder").length >= 2);
  const semTexto = [...d.querySelectorAll(".product-card")].slice(1);
  t("sem descricao/specs nao renderiza vazio", semTexto.every((c) => !c.querySelector(".product-desc,.product-specs")));
  const s = d.querySelector("[data-catalog-search]");
  const q = async (v) => { s.value = v; s.dispatchEvent(new w.Event("input")); await new Promise((r) => setTimeout(r, 250)); return d.querySelectorAll(".product-feature,.product-card").length; };
  t("busca 'lampada' (sem acento) acha 'Lâmpada'", (await q("lampada")) === 1);
  t("busca 'lâmpada' (com acento)", (await q("lâmpada")) === 1);
  t("busca 'MOTO' case-insensitive", (await q("MOTO")) === 1);
  const n = await q("xyz\"&<b>");
  const st = d.querySelector(".catalog-state--none");
  t("sem resultado mostra estado + link wa", n === 0 && !!st && /text=/.test(st.querySelector("a").href));
  t("sem resultado nao injeta HTML", !d.querySelector("[data-catalog-results] b"));
  if (st) console.log("  msg busca:", decodeURIComponent(st.querySelector("a").href.split("?text=")[1]));
  await q("");
  d.querySelectorAll(".chip")[2].click();
  t("chip Interior filtra 1", d.querySelectorAll(".product-feature,.product-card").length === 1);
  d.querySelectorAll(".chip")[0].click();
  t("busca por categoria 'farois' acha 2", (await q("farois")) === 2);
  await q("");
  w.JAMPA_PRODUCTS = [];
  w.JampaCatalog.render();
  t("JampaCatalog.render() redesenha com lista nova", !!d.querySelector(".catalog-state--empty") && d.querySelector("[data-catalog-tools]").hidden);
}
// ---- destaque so com featured=true + selos tecnicos do nome
{
  const P = [
    { id: "x", name: "LED 40.000LM PREMIUM", category: "Faróis", image: "assets/x.jpg", priceCents: 29990 },
    { id: "y", name: "Kit H4 6500K/8000K 9600 LM", category: "Faróis", image: "assets/y.jpg", featured: true },
    { id: "z", name: "Lâmpada pingo T10", category: "Setas", image: null }
  ];
  const { d, errors } = load(P);
  t("featured: sem erros", errors.length === 0, errors.join("|"));
  t("featured: bloco de destaque + grade com o resto", d.querySelector(".product-feature .product-name").textContent === P[1].name && d.querySelectorAll(".product-grid .product-card").length === 2);
  const selos = [...d.querySelectorAll(".product-card")].map((c) => [...c.querySelectorAll(".product-badges li")].map((li) => li.textContent).join("+"));
  t("selos so com numero no nome", selos.join("|") === "40.000 LM|", selos.join("|"));
  const selosDestaque = [...d.querySelectorAll(".product-feature .product-badges li")].map((li) => li.textContent).join("+");
  t("selos no destaque so com lumens", selosDestaque === "9600 LM", selosDestaque);
}
// ---- cards de categoria: capa prefere destaque com foto; preco minimo ignora 0 e null
{
  const P = [
    { id: "p1", name: "Farol A", category: "Faróis", image: "assets/a.jpg", priceCents: 9000 },
    { id: "p2", name: "Farol B", category: "Faróis", image: "assets/b.jpg", imageAlt: "Farol B aceso", priceCents: 0, featured: true },
    { id: "p3", name: "Farol C", category: "Faróis", image: null, priceCents: 4500 },
    { id: "p4", name: "Seta D", category: "Setas", image: null, priceCents: null },
    { id: "p5", name: "Seta E", category: "Setas", image: "assets/e.jpg", priceCents: 0 }
  ];
  const { d, errors } = load(P);
  t("cards de categoria: sem erros", errors.length === 0, errors.join("|"));
  const cards = [...d.querySelectorAll(".lane-card")];
  const resumo = cards.map((a) => a.dataset.category + ":" + a.querySelector(".lane-card__count").textContent + ":" + (a.querySelector(".lane-card__price")?.textContent.replace(/\s/g, " ") || "-") + ":" + (a.querySelector("img")?.getAttribute("src") || "ph"));
  t("cards de categoria: um por categoria, menor preco > 0 e capa com destaque", resumo.join(",") === "farois:3 produtos:a partir de R$ 45,00:assets/b.jpg,setas:2 produtos:-:assets/e.jpg", resumo.join(","));
  t("cards de categoria: titulo da faixa", d.querySelector(".about-lanes__title").textContent.trim() !== "" && d.querySelector(".lanes").getAttribute("aria-labelledby") === d.querySelector(".about-lanes__title").id);
}
// ---- avaliacoes via API (fetch simulado em window)
{
  const res = (o, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(o) });
  const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  const AP = (id, name, cat, extra = {}) => ({ id, name, slug: "p" + id, category: cat, description: null, specs: null, image: null, priceCents: null, featured: false, active: true, sortOrder: 0, ...extra });
  const FAROIS = { id: 1, name: "Faróis", slug: "farois" };
  const SETAS = { id: 2, name: "Setas", slug: "setas" };
  const PRODUCTS = [AP(3, "LED 15.000LM", FAROIS), AP(7, "Kit H4", FAROIS), AP(4, "Pingo T10", SETAS), AP(5, "Fita interna", null)];
  const CATS = [{ ...FAROIS, sortOrder: 0 }, { ...SETAS, sortOrder: 1 }];
  const R = (id, author, rating, extra = {}) => ({ id, author, rating, comment: null, product: { id: 3, name: "LED 15.000LM" }, images: [], createdAt: "2026-12-05T12:00:00.000Z", ...extra });
  const dist = (o) => ({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, ...o });
  const EMPTY = { reviews: [], summary: { count: 0, average: null, distribution: dist({}) }, hasMore: false };
  const PAGE1 = {
    reviews: [
      R(3, "Maria", 5, { comment: "Ficou ótimo\nRecomendo", images: [{ url: "/uploads/reviews/3-ab12cd34.webp" }, { url: "javascript:alert(1)" }] }),
      R(2, "João", 4, { product: { id: null, name: "Produto antigo" } })
    ],
    summary: { count: 3, average: 4.7, distribution: dist({ 5: 2, 4: 1 }) },
    hasMore: true
  };
  const PAGE2 = { reviews: [R(1, "Ana", 5)], summary: PAGE1.summary, hasMore: false };

  function api({ reviews = PAGE1, post } = {}) {
    const calls = [];
    const fetch = (url, opts = {}) => {
      calls.push({ url, method: opts.method || "GET", body: opts.body });
      if (url.startsWith("/api/products")) return res({ products: PRODUCTS });
      if (url.startsWith("/api/categories")) return res({ categories: CATS });
      if (url.startsWith("/api/reviews")) {
        if (opts.method === "POST") return post(JSON.parse(opts.body));
        if (typeof reviews === "function") return reviews(url);
        const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
        return res(offset === 0 ? reviews : PAGE2);
      }
      return Promise.reject(new Error("rota inesperada " + url));
    };
    return { fetch, calls, posts: () => calls.filter((c) => c.method === "POST") };
  }
  async function site(opts) {
    const mock = api(opts);
    const r = load(null, null, mock.fetch);
    await settle();
    return { ...r, mock };
  }
  const box = (d) => d.querySelector("[data-reviews]");
  const dialogOpen = (d) => d.querySelector("[data-review-dialog]").hasAttribute("open");

  // estado vazio
  {
    const { d, errors, mock } = await site({ reviews: EMPTY });
    t("avaliacoes vazio (API): sem erros", errors.length === 0, errors.join("|"));
    t("avaliacoes vazio (API): GET /api/reviews com limit e offset", mock.calls.some((c) => c.url === "/api/reviews?limit=12&offset=0"));
    const b = box(d);
    const cta = b.querySelector("button.reviews-empty__cta");
    t("avaliacoes vazio (API): convite para ser o primeiro e botao que abre o formulario", /primeiro a avaliar/.test(b.textContent) && !!cta && /Avaliar produto/.test(cta.textContent) && !b.querySelector('a[href*="wa.me"]') && !b.querySelector(".review-card,.reviews-summary"));
    cta.click();
    t("avaliacoes vazio (API): botao abre o dialog com foco no nome", dialogOpen(d) && d.activeElement.id === "review-nome");
    t("avaliacoes vazio (API): busy removido", !b.hasAttribute("aria-busy"));
  }

  // lista, resumo, distribuicao e ver mais
  {
    const { d, w, errors, mock } = await site();
    t("avaliacoes lista: sem erros", errors.length === 0, errors.join("|"));
    const b = box(d);
    t("avaliacoes resumo: media pt-BR, total e estrelas proporcionais", b.querySelector(".reviews-score__value").textContent.startsWith("4,7") && b.querySelector(".reviews-score__value .sr-only").textContent === "Média 4,7 de 5" && b.querySelector(".reviews-score__count").textContent === "3 avaliações" && Math.abs(Number(b.querySelector(".stars-meter").style.getPropertyValue("--v")) - 0.94) < 1e-9, b.querySelector(".reviews-score").textContent);
    const rows = [...b.querySelectorAll(".reviews-dist__row")];
    const resumo = rows.map((r) => r.dataset.stars + "=" + r.querySelector(".reviews-dist__count").firstChild.textContent + "@" + Number(r.querySelector(".reviews-dist__bar").style.getPropertyValue("--v")).toFixed(2));
    t("avaliacoes resumo: distribuicao de 5 a 1 com largura via CSSOM", resumo.join(",") === "5=2@0.67,4=1@0.33,3=0@0.00,2=0@0.00,1=0@0.00", resumo.join(","));
    t("avaliacoes resumo: nenhum atributo style inline vindo do HTML", !/style=/.test(rd("index.html")));
    const cards = [...b.querySelectorAll(".review-card")];
    t("avaliacoes lista: um card por avaliacao", cards.length === 2, String(cards.length));
    const c1 = cards[0];
    t("avaliacao card: nome, estrelas, produto, comentario e data pt-BR", c1.querySelector(".review-card__author").textContent === "Maria" && c1.querySelector(".review-card__stars .sr-only").textContent === "Nota 5 de 5" && c1.querySelectorAll(".stars__on svg").length === 5 && /LED 15\.000LM/.test(c1.querySelector(".review-card__product").textContent) && c1.querySelector(".review-card__comment").textContent === "Ficou ótimo\nRecomendo" && /^0?5 de dezembro de 2026$/.test(c1.querySelector("time").textContent) && c1.querySelector("time").getAttribute("datetime") === "2026-12-05T12:00:00.000Z", c1.textContent);
    const fotos = [...c1.querySelectorAll(".review-card__photo")];
    t("avaliacao card: miniatura abre em nova aba e ignora URL nao local", fotos.length === 1 && fotos[0].getAttribute("href") === "/uploads/reviews/3-ab12cd34.webp" && fotos[0].target === "_blank" && /noopener/.test(fotos[0].rel) && /Ampliar foto 1 de Maria/.test(fotos[0].getAttribute("aria-label")) && fotos[0].querySelector("img").getAttribute("loading") === "lazy");
    t("avaliacao card: produto excluido mantem o nome", /Produto antigo/.test(cards[1].querySelector(".review-card__product").textContent) && cards[1].querySelectorAll(".stars__on svg").length === 4 && cards[1].querySelectorAll(".stars__off svg").length === 1);
    const mais = b.querySelector("[data-reviews-more]");
    t("ver mais: visivel quando hasMore", !!mais && !mais.hidden && mais.textContent === "Ver mais avaliações");
    mais.click();
    t("ver mais: bloqueado enquanto carrega", mais.disabled && mais.textContent === "Carregando…");
    mais.click();
    await settle();
    const gets = mock.calls.filter((c) => c.url.startsWith("/api/reviews?")).map((c) => c.url);
    t("ver mais: uma requisicao com offset", gets.join(",") === "/api/reviews?limit=12&offset=0,/api/reviews?limit=12&offset=2", gets.join(","));
    t("ver mais: acrescenta no fim, foca o primeiro novo e some sem hasMore", b.querySelectorAll(".review-card").length === 3 && b.querySelectorAll(".review-card")[2].querySelector(".review-card__author").textContent === "Ana" && d.activeElement === b.querySelectorAll(".review-card")[2] && mais.hidden);
    t("avaliacoes lista: botao Avaliar produto no resumo", !!b.querySelector("button.reviews-open[aria-haspopup=dialog]"));
    void w;
  }

  // XSS no nome do cliente
  {
    const evil = '<img src=x onerror="window.__xss=1"><b>Bob</b>';
    const { d, w, errors } = await site({ reviews: { reviews: [R(9, evil, 3, { comment: "<script>window.__xss=2</script>", product: { id: 3, name: "<i>P</i>" } })], summary: { count: 1, average: 3, distribution: dist({ 3: 1 }) }, hasMore: false } });
    const c = box(d).querySelector(".review-card");
    t("XSS: nome, comentario e produto renderizados como texto", errors.length === 0 && c.querySelector(".review-card__author").textContent === evil && !c.querySelector(".review-card__author img,.review-card__author b,script,i") && /<script>/.test(c.querySelector(".review-card__comment").textContent) && w.__xss === undefined, errors.join("|"));
  }

  // API indisponivel: erro HTTP e formato inesperado
  for (const [nome, reviews] of [["500", () => res({ error: { code: "INTERNAL" } }, 500)], ["rede", () => Promise.reject(new Error("x"))], ["formato", () => res({ products: [] })]]) {
    const { d, errors } = await site({ reviews });
    const b = box(d);
    const a = b.querySelector(".reviews-empty a");
    t("API indisponivel (" + nome + "): convite com WhatsApp e sem botao do formulario", errors.length === 0 && !!a && a.getAttribute("data-wa-context") === "reviews" && /^https:\/\/wa\.me\/5583987030318\?text=/.test(a.href) && !b.querySelector("button") && !b.hasAttribute("aria-busy") && !dialogOpen(d), errors.join("|"));
  }

  // formulario
  {
    let resolvePost;
    const created = R(10, "Carla", 5, { comment: "Top", product: { id: 3, name: "LED 15.000LM" }, images: [{ url: "/uploads/reviews/10-aa.webp" }] });
    const { d, w, errors, mock } = await site({ post: () => new Promise((r) => { resolvePost = r; }) });
    const form = d.querySelector("[data-review-form]");
    const submit = () => form.dispatchEvent(new w.Event("submit", { cancelable: true }));
    const nameI = d.getElementById("review-nome");
    const sel = d.getElementById("review-produto");
    const group = d.querySelector("[data-rating]");
    const radios = [...d.querySelectorAll('input[name="rating"]')];
    d.querySelector(".reviews-open").click();
    t("form: abre no dialog", dialogOpen(d));
    const grupos = [...sel.querySelectorAll("optgroup")].map((g) => g.label + ":" + [...g.querySelectorAll("option")].map((o) => o.value + "=" + o.textContent).join("/"));
    t("form: select com produtos ativos agrupados por categoria (optgroup)", grupos.join(" | ") === "Faróis:7=Kit H4/3=LED 15.000LM | Setas:4=Pingo T10 | Outros:5=Fita interna" && sel.options[0].value === "" && sel.required, grupos.join(" | "));
    submit();
    const inval = [nameI, sel, group].map((e) => e.getAttribute("aria-invalid"));
    t("form: valida sem nome, sem produto e sem nota", inval.join() === "true,true,true" && d.getElementById("review-nome-erro").textContent === "Informe o seu nome." && d.getElementById("review-produto-erro").textContent === "Escolha um produto da lista." && d.getElementById("review-nota-erro").textContent === "Escolha uma nota de 1 a 5 estrelas." && !d.getElementById("review-nota-erro").hidden && d.activeElement === nameI && mock.posts().length === 0, inval.join());
    t("form: erros ligados por aria-describedby", nameI.getAttribute("aria-describedby") === "review-nome-erro" && sel.getAttribute("aria-describedby") === "review-produto-erro" && group.getAttribute("aria-describedby") === "review-nota-erro");
    nameI.value = " ​ ";
    submit();
    t("form: nome so com caractere invisivel recusado como no servidor", d.getElementById("review-nome-erro").textContent === "O nome precisa ter pelo menos um caractere visível.");
    nameI.value = "C";
    submit();
    t("form: nome de 1 caractere recusado", d.getElementById("review-nome-erro").textContent === "O nome deve ter de 2 a 60 caracteres.");
    // estrelas por teclado
    const key = (el, k) => el.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    radios[0].focus();
    key(radios[0], "ArrowRight");
    t("estrelas: seta para a direita marca 2", radios[1].checked && d.activeElement === radios[1]);
    key(radios[1], "End");
    key(radios[4], "ArrowRight");
    key(radios[4], "ArrowLeft");
    const acesas = d.querySelectorAll(".rating-input__star.is-on").length;
    t("estrelas: End, limite em 5 e seta para a esquerda (4 de 5)", radios[3].checked && acesas === 4 && d.querySelector("[data-rating-text]").textContent === "4 de 5" && group.getAttribute("aria-invalid") === null, acesas);
    t("estrelas: radios com rotulo 'N de 5'", radios.map((r) => r.closest("label").querySelector(".sr-only").textContent).join() === "1 de 5,2 de 5,3 de 5,4 de 5,5 de 5");
    key(radios[3], "Home");
    t("estrelas: Home volta para 1", radios[0].checked);
    radios[4].click();
    t("estrelas: clique marca 5", radios[4].checked && d.querySelectorAll(".rating-input__star.is-on").length === 5);
    // honeypot
    const hp = d.getElementById("review-website");
    t("honeypot: campo website presente, fora do Tab, sem autocomplete e escondido", !!hp && hp.name === "website" && hp.getAttribute("tabindex") === "-1" && hp.getAttribute("autocomplete") === "off" && hp.closest('[aria-hidden="true"]') !== null && hp.closest(".review-hp") !== null && !!d.querySelector('label[for="review-website"]'));
    // fotos: limite de 3 sem canvas
    const lim = w.JampaReviews.limitPhotos(2, [new w.File(["a"], "a.jpg", { type: "image/jpeg" }), new w.File(["b"], "b.png", { type: "image/png" }), new w.File(["c"], "c.txt", { type: "text/plain" })], 3);
    t("fotos: limitPhotos aceita so imagens e ate completar 3", lim.accepted.length === 1 && lim.accepted[0].name === "a.jpg" && lim.ignored === 1 && lim.notImage === 1 && w.JampaReviews.maxPhotos === 3);
    const resized = [];
    w.JampaReviews.resizeImage = (f) => { resized.push(f.name); return Promise.resolve("data:image/webp;base64,UklGRg" + resized.length); };
    const input = d.getElementById("review-fotos");
    t("fotos: input de arquivo image/* multiple", input.type === "file" && input.accept === "image/*" && input.multiple);
    const pick = (files) => { Object.defineProperty(input, "files", { value: files, configurable: true }); input.dispatchEvent(new w.Event("change", { bubbles: true })); };
    pick(["1", "2", "3", "4"].map((n) => new w.File([n], n + ".jpg", { type: "image/jpeg" })));
    await settle();
    const thumbs = () => [...d.querySelectorAll("[data-review-photos] img")];
    t("fotos: 4 escolhidas -> 3 previas data: e aviso", thumbs().length === 3 && thumbs().every((i) => i.getAttribute("src").startsWith("data:image/webp")) && resized.join() === "1.jpg,2.jpg,3.jpg" && /até 3 fotos/.test(d.getElementById("review-fotos-erro").textContent) && input.disabled, resized.join());
    d.querySelectorAll(".review-photos__remove")[1].click();
    t("fotos: remover tira a previa e libera o campo", thumbs().length === 2 && !input.disabled && d.querySelectorAll(".review-photos__remove").length === 2 && [...d.querySelectorAll(".review-photos__remove")].every((b) => /^Remover foto \d$/.test(b.getAttribute("aria-label"))));
    // envio ok
    nameI.value = "  Carla  ";
    sel.value = "3";
    sel.dispatchEvent(new w.Event("change", { bubbles: true }));
    d.getElementById("review-comentario").value = "Top";
    d.getElementById("review-comentario").dispatchEvent(new w.Event("input", { bubbles: true }));
    t("form: contador do comentario", d.getElementById("review-comentario-contador").textContent === "3 de 1000 caracteres");
    submit();
    await settle(5);
    submit();
    await settle(5);
    const btn = d.querySelector("[data-review-submit]");
    t("envio: botao bloqueado com 'Enviando…' e sem envio duplo", btn.disabled && btn.textContent === "Enviando…" && mock.posts().length === 1, String(mock.posts().length));
    const body = JSON.parse(mock.posts()[0].body);
    t("envio: corpo JSON do contrato", body.author === "Carla" && body.productId === 3 && body.rating === 5 && body.comment === "Top" && body.website === "" && body.images.length === 2 && body.images.every((s) => s.startsWith("data:image/webp;base64,")), JSON.stringify(body).slice(0, 200));
    resolvePost(res({ review: created }, 201));
    await settle();
    const b = box(d);
    t("envio OK: fecha o dialog, avisa e coloca a avaliacao no topo", !dialogOpen(d) && /Obrigado/.test(d.querySelector("[data-reviews-notice]").textContent) && b.querySelector(".review-card .review-card__author").textContent === "Carla" && b.querySelectorAll(".review-card").length === 3);
    t("envio OK: resumo atualizado (4 avaliacoes, media 4,8, 5 estrelas = 3)", b.querySelector(".reviews-score__count").textContent === "4 avaliações" && b.querySelector(".reviews-score__value").textContent.startsWith("4,8") && b.querySelector('.reviews-dist__row[data-stars="5"] .reviews-dist__count').firstChild.textContent === "3");
    t("envio OK: formulario limpo e botao liberado", nameI.value === "" && sel.value === "" && !radios.some((r) => r.checked) && thumbs().length === 0 && !btn.disabled && btn.textContent === "Publicar avaliação");
    t("form: sem erros de script", errors.length === 0, errors.join("|"));
  }

  // erros do servidor
  {
    const answers = [];
    const { d, w, errors } = await site({ reviews: EMPTY, post: () => answers.shift()() });
    const form = d.querySelector("[data-review-form]");
    const fillForm = () => {
      d.getElementById("review-nome").value = "Maria";
      d.getElementById("review-produto").value = "4";
      d.querySelectorAll('input[name="rating"]')[2].click();
    };
    const send = async () => { form.dispatchEvent(new w.Event("submit", { cancelable: true })); await settle(); };
    d.querySelector(".reviews-empty__cta").click();
    fillForm();
    answers.push(() => res({ error: { code: "VALIDATION", message: "Dados inválidos.", fields: { author: "O nome deve ter de 2 a 60 caracteres.", productId: "Escolha um produto da lista." } } }, 400));
    await send();
    t("erro VALIDATION: mensagem do servidor no campo", d.getElementById("review-nome-erro").textContent === "O nome deve ter de 2 a 60 caracteres." && d.getElementById("review-nome").getAttribute("aria-invalid") === "true" && d.getElementById("review-produto-erro").textContent === "Escolha um produto da lista." && dialogOpen(d) && d.activeElement.id === "review-nome");
    answers.push(() => res({ error: { code: "RATE_LIMITED", message: "x" } }, 429));
    await send();
    const status = d.querySelector("[data-review-form-status]").textContent;
    const btn = d.querySelector("[data-review-submit]");
    t("erro 429: mensagem amigavel e botao liberado", /muitas avaliações/.test(status) && !btn.disabled && dialogOpen(d), status);
    answers.push(() => res({ error: { code: "PAYLOAD_TOO_LARGE" } }, 413));
    await send();
    t("erro 413: aviso nas fotos", /grandes demais/.test(d.getElementById("review-fotos-erro").textContent));
    answers.push(() => Promise.reject(new TypeError("Failed to fetch")));
    await send();
    t("falha de rede: mensagem de conexao", /Sem conexão/.test(d.querySelector("[data-review-form-status]").textContent));
    answers.push(() => res({ review: R(20, "Maria", 3, { product: { id: 4, name: "Pingo T10" } }) }, 201));
    await send();
    const b = box(d);
    t("envio OK a partir do vazio: troca o convite pela lista com resumo", !b.querySelector(".reviews-empty") && b.querySelectorAll(".review-card").length === 1 && b.querySelector(".reviews-score__count").textContent === "1 avaliação" && b.querySelector(".reviews-score__value").textContent.startsWith("3,0"));
    t("erros do servidor: sem erros de script", errors.length === 0, errors.join("|"));
  }
}
// ---- sem numero de WhatsApp: links caem no catalogo
{
  const { d, errors } = load(null, 'window.JAMPA_CONFIG.whatsapp = "";');
  t("whatsapp vazio nao gera erro", errors.length === 0, errors.join("|"));
  const hrefs = [...d.querySelectorAll("[data-wa]")].map((a) => a.getAttribute("href"));
  t("whatsapp vazio: links [data-wa] caem no catalogUrl", hrefs.every((h) => h === "https://wa.me/c/5583987030318"), hrefs.join(","));
}
console.log(`\n${pass} passaram, ${fail} falharam`);
test("smoke jsdom do site", () => {
  assert.ok(pass > 0, "nenhuma verificação rodou");
  assert.equal(fail, 0, `${fail} verificação(ões) do smoke falharam; veja as linhas FALHOU acima`);
});
