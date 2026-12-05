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

function load(products, configPatch) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (m) => errors.push(String(m)));
  vc.on("warn", (m) => errors.push(String(m)));
  const dom = new JSDOM(rd("index.html"), { runScripts: "outside-only", url: "http://localhost:8090/", virtualConsole: vc });
  const w = dom.window;
  w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  w.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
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
  t("secao Como funciona com 3 passos", d.querySelectorAll("#como-funciona .step").length === 3);
  t("paineis do FAQ sem role=region", d.querySelectorAll('.faq-a[role="region"]').length === 0);
  t("JampaCatalog.render exposto", typeof d.defaultView.JampaCatalog?.render === "function");
  t("slogan no header e no footer", [...d.querySelectorAll(".brand-tag")].map((e) => e.textContent).join("|") === "Iluminação automotiva|Iluminação automotiva");
  t("sem bolinhas decorativas (fita LED, pontos dos rótulos, halo do logo)", !d.querySelector(".led-strip,.k-label__dot,.brand-halo,.brand-dot,.hero-place,.final-cta__glow"));
  t("hero: foto com fetchpriority e sem tinta enquanto nao carrega", d.querySelector('[data-hero-photo] img[fetchpriority="high"][srcset]') !== null && !d.querySelector("[data-hero]").classList.contains("has-photo") && !!d.querySelector('link[rel="preload"][as="image"][imagesrcset]'));
  t("faixa de confianca com 4 fatos", d.querySelectorAll(".trust li").length === 4);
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
  t("FAQ com 7 perguntas", f.length === 7);
  f[0].click();
  t("FAQ abre: aria-expanded=true e painel visivel", f[0].getAttribute("aria-expanded") === "true" && !d.getElementById("faq-resposta-1").hidden);
  f[0].click();
  t("FAQ fecha: aria-expanded=false", f[0].getAttribute("aria-expanded") === "false");
  const noName = [...d.querySelectorAll("button")].filter((b) => !b.textContent.trim() && !b.getAttribute("aria-label"));
  t("botoes com nome acessivel", noName.length === 0);
  // kelvin
  const k = [...d.querySelectorAll(".kelvin-option")];
  k[0].click();
  t("kelvin clique 3000K", k[0].getAttribute("aria-checked") === "true" && k[2].getAttribute("aria-checked") === "false" && d.documentElement.style.getPropertyValue("--light") === "#FFB547");
  const ev = (key) => k[0].dispatchEvent(new (d.defaultView.KeyboardEvent)("keydown", { key, bubbles: true, cancelable: true }));
  ev("ArrowRight");
  t("kelvin seta direita -> 4300K", k[1].getAttribute("aria-checked") === "true");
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
  const lanes = [...d.querySelectorAll(".lane")].map((a) => a.dataset.category + ":" + a.querySelector(".lane__count").textContent);
  t("sobre: faixas com contagem por categoria", lanes.join(",") === "farois:2 produtos,interior:1 produto", lanes.join(","));
  d.querySelectorAll(".lane")[1].click();
  t("faixa filtra o catalogo e ativa o chip", d.querySelectorAll(".product-feature,.product-card").length === 1 && d.querySelector('.chip[data-category="interior"]').getAttribute("aria-pressed") === "true");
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
  t("selos no destaque", selosDestaque === "9600 LM+6500K+8000K", selosDestaque);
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
