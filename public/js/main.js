/*
 * Comportamento da landing page da JampaLeds.
 * Lê window.JAMPA_CONFIG (js/config.js). O catálogo vem de GET /api/products e
 * GET /api/categories; se a API não responder (file://, servidor fora do ar), usa
 * window.JAMPA_PRODUCTS (js/products.js) convertido para o mesmo formato.
 * Todo conteúdo dinâmico é inserido com textContent, nunca innerHTML.
 * window.JampaCatalog.render() redesenha a partir de window.JAMPA_PRODUCTS;
 * window.JampaCatalog.reload() busca a API de novo;
 * window.JampaCatalog.search(texto) e .filterCategory(slug) aplicam busca e filtro.
 * A seção Sobre recebe os mesmos dados via onCatalogData(), sem nova requisição.
 */
(function () {
  "use strict";

  const CFG = window.JAMPA_CONFIG || {};
  const MSG = CFG.messages || {};
  const SVG_NS = "http://www.w3.org/2000/svg";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const isHttp = location.protocol === "http:" || location.protocol === "https:";
  const API_TIMEOUT_MS = 8000;
  const priceFormat = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

  /* ---------- Utilitários ---------- */

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        const value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === "class") node.className = value;
        else if (key === "text") node.textContent = value;
        else node.setAttribute(key, value === true ? "" : String(value));
      });
    }
    if (children) {
      children.forEach(function (child) {
        if (child === null || child === undefined) return;
        node.append(typeof child === "string" ? document.createTextNode(child) : child);
      });
    }
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", "#i-" + name);
    svg.append(use);
    return svg;
  }

  function fill(template, values) {
    return String(template || "").replace(/\{(\w+)\}/g, function (match, key) {
      return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match;
    });
  }

  /* Único ponto que monta links do WhatsApp. Sem número configurado,
     cai no catálogo (se houver) ou na seção de contato. */
  function waLink(message) {
    const number = String(CFG.whatsapp || "").replace(/\D/g, "");
    if (!number) return hasText(CFG.catalogUrl) ? CFG.catalogUrl : "#contato";
    const base = "https://wa.me/" + number;
    return message ? base + "?text=" + encodeURIComponent(message) : base;
  }

  function setLinkTarget(a) {
    if (a.getAttribute("href").charAt(0) === "#") {
      a.removeAttribute("target");
      a.removeAttribute("rel");
    } else {
      a.target = "_blank";
      a.rel = "noopener";
    }
  }

  /* context: um dos contextos aceitos por POST /api/events (hero, product, faq...). */
  function waAnchor(label, message, className, withIcon, context, productId) {
    const a = el("a", {
      class: className,
      href: waLink(message),
      "data-wa-context": context,
      "data-product-id": productId === null || productId === undefined ? null : productId
    });
    setLinkTarget(a);
    if (withIcon) a.append(icon("wa"));
    a.append(el("span", { text: label }));
    return a;
  }

  function normalize(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  function hasText(value) {
    return typeof value === "string" && value.trim() !== "";
  }

  /* ---------- Links e textos estáticos ---------- */

  function initStaticLinks() {
    document.querySelectorAll("[data-wa]").forEach(function (a) {
      a.href = waLink(MSG[a.getAttribute("data-wa")]);
      setLinkTarget(a);
    });
    if (hasText(CFG.whatsappDisplay)) {
      document.querySelectorAll("[data-wa-display]").forEach(function (node) {
        node.textContent = CFG.whatsappDisplay;
      });
    }
    if (hasText(CFG.catalogUrl)) {
      document.querySelectorAll("[data-catalog-link]").forEach(function (a) {
        a.href = CFG.catalogUrl;
      });
    }
    const year = document.querySelector("[data-year]");
    if (year) year.textContent = String(new Date().getFullYear());
  }

  /* ---------- Rastreamento de cliques no WhatsApp ---------- */

  const WA_CONTEXTS = ["hero", "product", "header", "floating", "about", "catalog", "faq", "contact", "final", "footer", "reviews", "search"];

  function trackWhatsapp(event) {
    if (event.type === "auxclick" && event.button !== 1) return;
    const link = event.target.closest ? event.target.closest("a[href]") : null;
    if (!link || !/^https:\/\/wa\.me\//.test(link.href)) return;
    const context = link.getAttribute("data-wa-context");
    if (WA_CONTEXTS.indexOf(context) === -1) return;
    const rawId = link.getAttribute("data-product-id");
    const productId = rawId !== null && /^\d+$/.test(rawId) ? Number(rawId) : null;
    try {
      navigator.sendBeacon("/api/events", JSON.stringify({ type: "whatsapp_click", context: context, productId: productId }));
    } catch (error) {
      /* O rastreamento nunca pode atrapalhar a abertura do WhatsApp. */
    }
  }

  function initTracking() {
    if (!isHttp || !navigator.sendBeacon) return;
    document.addEventListener("click", trackWhatsapp, true);
    document.addEventListener("auxclick", trackWhatsapp, true);
  }

  /* ---------- Cabeçalho fixo e menu mobile ---------- */

  function initHeader() {
    const header = document.querySelector("[data-header]");
    const sentinel = document.querySelector(".scroll-sentinel");
    if (header && sentinel && "IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        header.classList.toggle("is-scrolled", !entries[0].isIntersecting);
      }).observe(sentinel);
    }

    const toggle = document.querySelector("[data-nav-toggle]");
    const nav = document.querySelector("[data-nav]");
    if (!header || !toggle || !nav) return;
    const desktop = window.matchMedia("(min-width: 960px)");

    function setOpen(open, returnFocus) {
      toggle.setAttribute("aria-expanded", String(open));
      header.classList.toggle("is-open", open);
      document.body.classList.toggle("menu-open", open);
      if (!open && returnFocus) toggle.focus();
      if (open) {
        const first = nav.querySelector("a");
        if (first) first.focus();
      }
    }

    toggle.addEventListener("click", function () {
      setOpen(toggle.getAttribute("aria-expanded") !== "true", false);
    });

    nav.addEventListener("click", function (event) {
      if (event.target.closest("a") && !desktop.matches) setOpen(false, false);
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
        setOpen(false, true);
      }
    });

    desktop.addEventListener("change", function (event) {
      if (event.matches) setOpen(false, false);
    });
  }

  /* ---------- Seletor de temperatura de cor ---------- */

  function initKelvin() {
    const group = document.querySelector("[data-kelvin-group]");
    if (!group) return;
    const options = Array.prototype.slice.call(group.querySelectorAll('[role="radio"]'));
    const hint = document.querySelector("[data-kelvin-hint]");

    function select(index, focus) {
      options.forEach(function (option, i) {
        const active = i === index;
        option.setAttribute("aria-checked", String(active));
        option.tabIndex = active ? 0 : -1;
      });
      const chosen = options[index];
      document.documentElement.style.setProperty("--light", chosen.getAttribute("data-color"));
      if (hint) hint.textContent = chosen.getAttribute("data-hint");
      if (focus) chosen.focus();
    }

    options.forEach(function (option, index) {
      option.addEventListener("click", function () {
        select(index, false);
      });
      option.addEventListener("keydown", function (event) {
        let next = null;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % options.length;
        else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = options.length - 1;
        if (next !== null) {
          event.preventDefault();
          select(next, true);
        }
      });
    });
  }

  /* ---------- Foto do hero ----------
     A foto é opcional: se carregar, o hero ganha .has-photo (tinta de cor e sombra
     para leitura); se faltar, a <picture> sai e fica o fundo desenhado. */

  function initHeroPhoto() {
    const hero = document.querySelector("[data-hero]");
    const picture = document.querySelector("[data-hero-photo]");
    if (!hero || !picture) return;
    const img = picture.querySelector("img");
    if (!img) return;

    function loaded() {
      hero.classList.add("has-photo");
    }

    function failed() {
      hero.classList.remove("has-photo");
      picture.remove();
    }

    if (img.complete) {
      if (img.naturalWidth > 0) loaded();
      else failed();
      return;
    }
    img.addEventListener("load", loaded, { once: true });
    img.addEventListener("error", failed, { once: true });
  }

  /* ---------- Encontre o LED do seu veículo ---------- */

  function initFinder() {
    const form = document.querySelector("[data-finder]");
    if (!form) return;
    const status = form.querySelector("[data-finder-status]");
    const model = form.querySelector("#finder-modelo");
    const year = form.querySelector("#finder-ano");
    const place = form.querySelector("#finder-local");
    if (!model || !year || !place) return;

    const fields = [
      { input: model, valid: function (value) { return value.trim().length >= 2; } },
      {
        input: year,
        valid: function (value) {
          const n = Number(value);
          return /^\d{4}$/.test(value.trim()) && n >= 1950 && n <= 2027;
        }
      },
      { input: place, valid: function (value) { return value !== ""; } }
    ];

    function check(field) {
      const ok = field.valid(field.input.value);
      if (ok) field.input.removeAttribute("aria-invalid");
      else field.input.setAttribute("aria-invalid", "true");
      const error = document.getElementById(field.input.getAttribute("aria-describedby"));
      if (error) error.hidden = ok;
      return ok;
    }

    /* Depois do primeiro erro, o campo é revalidado enquanto a pessoa corrige. */
    fields.forEach(function (field) {
      ["input", "change"].forEach(function (type) {
        field.input.addEventListener(type, function () {
          if (field.input.hasAttribute("aria-invalid")) check(field);
        });
      });
    });

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      const invalid = fields.filter(function (field) { return !check(field); });
      if (invalid.length) {
        if (status) status.textContent = invalid.length === 1 ? "Corrija 1 campo para continuar." : "Corrija " + invalid.length + " campos para continuar.";
        invalid[0].input.focus();
        return;
      }
      if (status) status.textContent = "";
      const type = form.querySelector('input[name="tipo"]:checked');
      const message = fill(MSG.finder, {
        TIPO: type ? type.value : "Carro",
        MODELO: model.value.trim().replace(/\s+/g, " "),
        ANO: year.value.trim(),
        LOCAL: place.value
      });
      /* Link temporário: abre o WhatsApp pelo mesmo caminho dos outros botões
         (nova aba + rastreamento pelo data-wa-context). */
      const link = el("a", { href: waLink(message), "data-wa-context": form.getAttribute("data-wa-context") || "catalog", hidden: true });
      setLinkTarget(link);
      document.body.append(link);
      link.click();
      link.remove();
    });
  }

  /* ---------- Catálogo ---------- */

  function initials(name) {
    const words = String(name || "").trim().split(/\s+/).filter(function (word) {
      return word.length > 2 || /\d/.test(word);
    });
    const letters = words.slice(0, 2).map(function (word) { return word.charAt(0); }).join("");
    return (letters || String(name || "?").slice(0, 2)).toUpperCase();
  }

  function placeholder(product) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "product-placeholder");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Sem foto: " + product.name);
    const ring = document.createElementNS(SVG_NS, "circle");
    ring.setAttribute("cx", "50");
    ring.setAttribute("cy", "50");
    ring.setAttribute("r", "30");
    ring.setAttribute("class", "product-placeholder__ring");
    const text = document.createElementNS(SVG_NS, "text");
    text.setAttribute("x", "50");
    text.setAttribute("y", "50");
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("dominant-baseline", "central");
    text.setAttribute("class", "product-placeholder__text");
    text.textContent = initials(product.name);
    svg.append(ring, text);
    return svg;
  }

  function productMedia(product) {
    const media = el("div", { class: "product-media" });
    if (product.image && hasText(product.image.url)) {
      media.classList.add("product-media--photo");
      const img = el("img", {
        src: product.image.url,
        alt: hasText(product.image.alt) ? product.image.alt : product.name,
        loading: "lazy",
        decoding: "async",
        width: 800,
        height: 800
      });
      img.addEventListener("error", function () {
        media.classList.remove("product-media--photo");
        media.replaceChildren(placeholder(product));
      }, { once: true });
      media.append(img);
    } else {
      media.append(placeholder(product));
    }
    return media;
  }

  function productBody(product, featured) {
    const body = el("div", { class: "product-body" });
    if (product.category && hasText(product.category.name)) {
      body.append(el("p", { class: "product-category", text: product.category.name }));
    }
    body.append(el("h3", { class: featured ? "product-name product-name--lg" : "product-name", text: product.name }));
    if (Number.isInteger(product.priceCents) && product.priceCents >= 0) {
      body.append(el("p", {
        class: featured ? "product-price product-price--lg" : "product-price",
        text: priceFormat.format(product.priceCents / 100)
      }));
    }
    if (hasText(product.description)) body.append(el("p", { class: "product-desc", text: product.description }));
    if (Array.isArray(product.specs)) {
      const specs = product.specs.filter(hasText);
      if (specs.length) {
        body.append(el("ul", { class: "product-specs", "aria-label": "Especificações" }, specs.map(function (spec) {
          return el("li", { text: spec });
        })));
      }
    }
    body.append(waAnchor(
      featured ? "Consultar disponibilidade" : "Consultar no WhatsApp",
      fill(MSG.product, { NOME: product.name }),
      featured ? "btn btn--primary btn--wa product-cta" : "btn btn--primary btn--wa btn--sm product-cta",
      true,
      "product",
      typeof product.id === "number" ? product.id : null
    ));
    return body;
  }

  function renderFeatured(product) {
    return el("article", { class: "product-feature" }, [mediaWithBadges(product), productBody(product, true)]);
  }

  /* Selos técnicos lidos do NOME do produto, só quando o número está escrito nele:
     "LED 40.000LM PREMIUM" -> "40.000 LM"; "H4 6500K" -> "6500K". */
  function productBadges(name) {
    const badges = [];
    const patterns = [
      { re: /(\d{1,3}(?:\.\d{3})+|\d{3,6})\s*LM\b/gi, label: function (n) { return n + " LM"; } },
      { re: /\b(\d{4,5})\s*K\b/gi, label: function (n) { return n + "K"; } }
    ];
    patterns.forEach(function (pattern) {
      let match = pattern.re.exec(String(name || ""));
      while (match) {
        const text = pattern.label(match[1]);
        if (badges.indexOf(text) === -1) badges.push(text);
        match = pattern.re.exec(String(name || ""));
      }
    });
    return badges;
  }

  function mediaWithBadges(product) {
    const badges = productBadges(product.name);
    return el("div", { class: "product-card__media" }, [
      productMedia(product),
      badges.length ? el("ul", { class: "product-badges", "aria-label": "Destaques técnicos" }, badges.map(function (badge) {
        return el("li", { text: badge });
      })) : null
    ]);
  }

  function renderCard(product) {
    return el("li", { class: "product-card" }, [mediaWithBadges(product), productBody(product, false)]);
  }

  function stateBlock(className, title, text, actions) {
    const block = el("div", { class: "catalog-state " + className });
    block.append(el("h3", { class: "catalog-state__title", text: title }));
    block.append(el("p", { class: "catalog-state__text", text: text }));
    block.append(el("div", { class: "catalog-state__actions" }, actions));
    return block;
  }

  /* Esqueleto com o mesmo desenho da grade de cards, para não deslocar a página. */
  function skeleton() {
    function card() {
      return el("li", { class: "product-card catalog-skeleton" }, [
        el("div", { class: "product-card__media" }, [el("div", { class: "product-media" })]),
        el("div", { class: "product-body" }, [
          el("span", { class: "catalog-skeleton__line catalog-skeleton__line--sm" }),
          el("span", { class: "catalog-skeleton__line" }),
          el("span", { class: "catalog-skeleton__line catalog-skeleton__line--price" }),
          el("span", { class: "catalog-skeleton__line catalog-skeleton__line--btn" })
        ])
      ]);
    }
    return el("ul", { class: "product-grid", "aria-hidden": "true" }, [card(), card(), card(), card()]);
  }

  function slugify(text) {
    return normalize(text).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  /* Converte o formato de js/products.js para o formato da API. */
  function fromLocal(list) {
    return (Array.isArray(list) ? list : []).filter(function (p) {
      return p && hasText(p.name);
    }).map(function (p) {
      const category = hasText(p.category) ? { id: slugify(p.category), name: p.category.trim(), slug: slugify(p.category) } : null;
      return {
        id: p.id,
        name: p.name,
        category: category,
        description: hasText(p.description) ? p.description : null,
        specs: Array.isArray(p.specs) && p.specs.length ? p.specs : null,
        image: hasText(p.image) ? { url: p.image, alt: hasText(p.imageAlt) ? p.imageAlt : p.name } : null,
        priceCents: Number.isInteger(p.priceCents) && p.priceCents >= 0 ? p.priceCents : null,
        featured: p.featured === true
      };
    });
  }

  function categoriesOf(products) {
    const bySlug = {};
    const list = [];
    products.forEach(function (p) {
      if (!p.category || !hasText(p.category.slug)) return;
      if (!bySlug[p.category.slug]) {
        bySlug[p.category.slug] = { name: p.category.name, slug: p.category.slug, activeProductCount: 0 };
        list.push(bySlug[p.category.slug]);
      }
      bySlug[p.category.slug].activeProductCount += 1;
    });
    return list;
  }

  /* Dados do catálogo compartilhados com outras seções (Sobre). */
  const catalogListeners = [];

  function onCatalogData(listener) {
    catalogListeners.push(listener);
  }

  function publishCatalog(data) {
    catalogListeners.forEach(function (listener) {
      try {
        listener(data);
      } catch (error) {
        /* Uma seção com problema não pode derrubar o catálogo. */
      }
    });
  }

  /* Destaques primeiro, mantendo a ordem original no restante. */
  function featuredFirst(products) {
    return products.map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) {
      return (b.p.featured === true) - (a.p.featured === true) || a.i - b.i;
    }).map(function (item) { return item.p; });
  }

  function getJson(url) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? window.setTimeout(function () { controller.abort(); }, API_TIMEOUT_MS) : null;
    return window.fetch(url, { headers: { Accept: "application/json" }, signal: controller ? controller.signal : undefined })
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      })
      .finally(function () {
        if (timer) window.clearTimeout(timer);
      });
  }

  function fetchCatalog() {
    return Promise.all([getJson("/api/products"), getJson("/api/categories")]).then(function (data) {
      const products = data[0] && Array.isArray(data[0].products) ? data[0].products : null;
      const categories = data[1] && Array.isArray(data[1].categories) ? data[1].categories : null;
      if (!products || !categories) throw new Error("Resposta inesperada da API");
      return {
        products: products.filter(function (p) { return p && hasText(p.name); }),
        categories: categories.filter(function (c) { return c && hasText(c.slug) && hasText(c.name); })
      };
    });
  }

  function initCatalog() {
    const results = document.querySelector("[data-catalog-results]");
    const status = document.querySelector("[data-catalog-status]");
    const tools = document.querySelector("[data-catalog-tools]");
    const search = document.querySelector("[data-catalog-search]");
    const chipsBox = document.querySelector("[data-catalog-chips]");
    if (!results) return;

    const state = { query: search ? search.value : "", category: null, products: [], categories: [], index: [] };

    function renderList() {
      const query = normalize(state.query);
      const terms = query ? query.split(/\s+/) : [];
      const list = state.products.filter(function (p, i) {
        if (state.category && !(p.category && p.category.slug === state.category)) return false;
        return terms.every(function (term) { return state.index[i].indexOf(term) !== -1; });
      });

      if (!list.length) {
        const shown = state.query.trim();
        const message = shown ? fill(MSG.search, { TERMO: shown }) : MSG.catalogEmpty;
        results.replaceChildren(stateBlock(
          "catalog-state--none",
          shown ? "Nada encontrado para “" + shown + "”" : "Nenhum produto nesta categoria",
          "Pode ser que o produto ainda não esteja listado aqui. Pergunte pelo WhatsApp.",
          [waAnchor("Perguntar pelo WhatsApp", message, "btn btn--primary btn--wa", true, "search")]
        ));
        if (status) status.textContent = "Nenhum produto encontrado.";
        return;
      }

      /* Bloco de destaque só quando a loja marca um produto como destaque;
         o resto (ou tudo) vai para a grade de cards. */
      const fragment = document.createDocumentFragment();
      const top = list[0].featured === true ? list[0] : null;
      const rest = top ? list.slice(1) : list;
      if (top) fragment.append(renderFeatured(top));
      if (rest.length) fragment.append(el("ul", { class: "product-grid" }, rest.map(renderCard)));
      results.replaceChildren(fragment);
      if (status) {
        status.textContent = list.length === 1
          ? "1 produto encontrado."
          : list.length + " produtos encontrados.";
      }
    }

    function renderEmpty() {
      const actions = [];
      if (hasText(CFG.catalogUrl)) {
        const catalogLink = el("a", {
          class: "btn btn--primary",
          href: CFG.catalogUrl,
          target: "_blank",
          rel: "noopener",
          "data-wa-context": "catalog"
        });
        catalogLink.append(el("span", { text: "Ver catálogo no WhatsApp" }), icon("arrow"));
        actions.push(catalogLink);
      }
      actions.push(waAnchor("Perguntar pelo WhatsApp", MSG.catalogEmpty, "btn btn--ghost", true, "catalog"));
      results.replaceChildren(stateBlock(
        "catalog-state--empty",
        "Catálogo sendo atualizado",
        "Os produtos estão sendo organizados para aparecer aqui. Enquanto isso, veja o catálogo da loja no WhatsApp ou pergunte direto pelo que você procura.",
        actions
      ));
    }

    function renderChips() {
      if (!chipsBox) return;
      chipsBox.replaceChildren();
      chipsBox.hidden = true;
      const used = {};
      state.products.forEach(function (p) { if (p.category) used[p.category.slug] = true; });
      const categories = state.categories.filter(function (c) { return used[c.slug]; });
      if (categories.length < 2) return;
      const chipData = [{ label: "Todos", value: null }].concat(categories.map(function (c) { return { label: c.name, value: c.slug }; }));
      chipData.forEach(function (chip) {
        const button = el("button", {
          type: "button",
          class: "chip",
          "aria-pressed": String(chip.value === null),
          "data-category": chip.value || "",
          text: chip.label
        });
        button.addEventListener("click", function () {
          setCategory(chip.value);
          renderList();
        });
        chipsBox.append(button);
      });
      chipsBox.hidden = false;
    }

    function setCategory(slug) {
      state.category = slug || null;
      if (!chipsBox) return;
      chipsBox.querySelectorAll(".chip").forEach(function (b) {
        b.setAttribute("aria-pressed", String((b.getAttribute("data-category") || null) === state.category));
      });
    }

    function setQuery(text) {
      state.query = text;
      if (search) search.value = text;
    }

    /* Usado pelos atalhos da seção Sobre: busca por nome ou filtra por categoria. */
    function searchFor(text) {
      setQuery(String(text || ""));
      setCategory(null);
      if (state.products.length) renderList();
    }

    function filterCategory(slug) {
      setQuery("");
      setCategory(slug);
      if (state.products.length) renderList();
    }

    function show(products, categories) {
      state.products = featuredFirst(products);
      state.categories = Array.isArray(categories) && categories.length ? categories : categoriesOf(state.products);
      state.category = null;
      results.removeAttribute("aria-busy");
      if (status) status.textContent = "";

      if (!state.products.length) {
        if (tools) tools.hidden = true;
        if (chipsBox) chipsBox.replaceChildren();
        renderEmpty();
        return;
      }

      state.index = state.products.map(function (p) {
        return normalize([
          p.name,
          p.category ? p.category.name : "",
          p.description,
          Array.isArray(p.specs) ? p.specs.join(" ") : ""
        ].join(" "));
      });
      renderChips();
      if (tools) tools.hidden = false;
      renderList();
    }

    function showAndPublish(products, categories) {
      show(products, categories);
      publishCatalog({ products: state.products, categories: state.categories });
    }

    /* Redesenha a partir de window.JAMPA_PRODUCTS (formato de js/products.js). */
    function render() {
      showAndPublish(fromLocal(window.JAMPA_PRODUCTS), null);
    }

    function load() {
      if (!isHttp || typeof window.fetch !== "function") {
        render();
        return Promise.resolve();
      }
      results.setAttribute("aria-busy", "true");
      results.replaceChildren(skeleton());
      if (status) status.textContent = "Carregando catálogo…";
      return fetchCatalog().then(function (data) {
        showAndPublish(data.products, data.categories);
      }, function () {
        render();
      });
    }

    if (search) {
      let timer = null;
      search.addEventListener("input", function () {
        window.clearTimeout(timer);
        timer = window.setTimeout(function () {
          state.query = search.value;
          if (state.products.length) renderList();
        }, 150);
      });
    }

    window.JampaCatalog = { render: render, reload: load, search: searchFor, filterCategory: filterCategory };
    load();
  }

  /* ---------- Sobre: "a estrada acende" ---------- */

  const intFormat = new Intl.NumberFormat("pt-BR");

  /* Quebra o título em palavras (só nos espaços comuns, preservando &nbsp;)
     para cada uma acender quando o facho passa. Os destaques (.about-hl)
     já são palavras inteiras. */
  function splitWords(title) {
    let index = 0;
    Array.prototype.slice.call(title.childNodes).forEach(function (node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        node.classList.add("word");
        node.style.setProperty("--i", String(index));
        index += 1;
        return;
      }
      if (node.nodeType !== Node.TEXT_NODE) return;
      const fragment = document.createDocumentFragment();
      node.textContent.split(/( +)/).forEach(function (part) {
        if (!part) return;
        if (/^ +$/.test(part)) {
          fragment.append(part);
          return;
        }
        const word = el("span", { class: "word", text: part });
        word.style.setProperty("--i", String(index));
        index += 1;
        fragment.append(word);
      });
      node.replaceWith(fragment);
    });
    return index;
  }

  function initAboutTitle(title) {
    if (!title || reducedMotion.matches || !("IntersectionObserver" in window)) return;
    title.style.setProperty("--words", String(Math.max(1, splitWords(title))));
    title.classList.add("is-ready");
    const observer = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting) return;
      observer.disconnect();
      title.classList.add("is-lit");
    }, { threshold: 0.5 });
    observer.observe(title);
  }

  /* Maior número seguido de "LM" nos nomes (ex.: "LED 40.000LM PREMIUM"). */
  function maxLumens(products) {
    let max = 0;
    products.forEach(function (p) {
      const pattern = /(\d{1,3}(?:\.\d{3})+|\d+)\s*LM\b/gi;
      let match = pattern.exec(p.name);
      while (match) {
        max = Math.max(max, parseInt(match[1].replace(/\./g, ""), 10));
        match = pattern.exec(p.name);
      }
    });
    return max;
  }

  function aboutStat(label, value, format, unit) {
    const text = format(value);
    const live = el("span", { class: "about-stat__live", text: reducedMotion.matches ? text : format(0) });
    const node = el("div", { class: "about-stat" }, [
      el("dt", { class: "about-stat__label", text: label }),
      el("dd", { class: "about-stat__value" }, [
        el("span", { class: "sr-only", text: unit ? text + " " + unit : text }),
        el("span", { class: "about-stat__num", "aria-hidden": "true" }, [
          el("span", { class: "about-stat__ghost", text: text }),
          live
        ]),
        unit ? el("span", { class: "about-stat__unit", "aria-hidden": "true", text: unit }) : null
      ])
    ]);
    return { node: node, live: live, to: value, format: format };
  }

  function countUp(stats) {
    if (typeof window.requestAnimationFrame !== "function") {
      stats.forEach(function (stat) { stat.live.textContent = stat.format(stat.to); });
      return;
    }
    const duration = 1200;
    let start = null;
    function frame(now) {
      if (start === null) start = now;
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      stats.forEach(function (stat) {
        stat.live.textContent = stat.format(Math.round(stat.to * eased));
      });
      if (t < 1) window.requestAnimationFrame(frame);
    }
    window.requestAnimationFrame(frame);
  }

  function renderAboutStats(box, products, categories) {
    const stats = [];
    const prices = products.map(function (p) { return p.priceCents; }).filter(function (c) {
      return Number.isInteger(c) && c >= 0;
    });
    const lumens = maxLumens(products);
    const count = function (n) { return intFormat.format(n); };

    stats.push(aboutStat(products.length === 1 ? "Produto" : "Produtos", products.length, count));
    if (categories.length) stats.push(aboutStat(categories.length === 1 ? "Categoria" : "Categorias", categories.length, count));
    if (prices.length) {
      stats.push(aboutStat("A partir de", Math.min.apply(null, prices), function (cents) {
        return priceFormat.format(cents / 100);
      }));
    }
    if (lumens > 0) stats.push(aboutStat("Até", lumens, count, "lúmens"));

    box.replaceChildren.apply(box, stats.map(function (stat) { return stat.node; }));
    box.hidden = false;

    if (reducedMotion.matches) return;
    if (!("IntersectionObserver" in window)) {
      countUp(stats);
      return;
    }
    const observer = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting) return;
      observer.disconnect();
      countUp(stats);
    }, { threshold: 0.6 });
    observer.observe(box);
  }

  function roadList(products, duplicate) {
    const list = el("ul", {
      class: "about-road__list",
      "aria-labelledby": duplicate ? null : "estrada-titulo",
      "aria-hidden": duplicate ? "true" : null,
      inert: duplicate
    });
    products.forEach(function (p) {
      const img = el("img", { src: p.image.url, alt: "", width: "160", height: "120", loading: "lazy", decoding: "async" });
      img.addEventListener("error", function () {
        img.replaceWith(el("span", { class: "about-road__ph", text: initials(p.name) }));
      }, { once: true });
      const link = el("a", {
        class: "about-road__item",
        href: "#catalogo",
        "aria-label": "Ver " + p.name + " no catálogo"
      }, [
        el("span", { class: "about-road__media" }, [img]),
        el("span", { class: "about-road__name", text: p.name }),
        Number.isInteger(p.priceCents) ? el("span", { class: "about-road__price", text: priceFormat.format(p.priceCents / 100) }) : null
      ]);
      link.addEventListener("click", function () {
        if (window.JampaCatalog && window.JampaCatalog.search) window.JampaCatalog.search(p.name);
      });
      list.append(el("li", null, [link]));
    });
    return list;
  }

  function renderAboutRoad(road, track, products) {
    const withImage = products.filter(function (p) {
      return p.image && hasText(p.image.url);
    }).slice(0, 12);
    if (!withImage.length) {
      road.hidden = true;
      return;
    }
    track.replaceChildren(roadList(withImage, false), roadList(withImage, true));
    road.style.setProperty("--road-duration", Math.max(30, withImage.length * 5) + "s");
    road.hidden = false;
  }

  function renderAboutLanes(box, list, categories) {
    if (!categories.length) {
      box.hidden = true;
      return;
    }
    list.replaceChildren.apply(list, categories.map(function (c) {
      const link = el("a", { class: "lane", href: "#catalogo", "data-category": c.slug }, [
        el("span", { class: "lane__name", text: c.name }),
        el("span", { class: "lane__meta" }, [
          el("span", { class: "lane__count", text: c.count === 1 ? "1 produto" : intFormat.format(c.count) + " produtos" }),
          el("span", { class: "lane__go", "aria-hidden": "true" }, [icon("arrow"), "ver no catálogo"])
        ]),
        el("span", { class: "lane__light", "aria-hidden": "true" })
      ]);
      link.addEventListener("click", function () {
        if (window.JampaCatalog && window.JampaCatalog.filterCategory) window.JampaCatalog.filterCategory(c.slug);
      });
      return el("li", null, [link]);
    }));
    box.hidden = false;
  }

  function initAbout() {
    const about = document.querySelector("[data-about]");
    if (!about) return;
    initAboutTitle(about.querySelector("[data-about-title]"));

    const stats = about.querySelector("[data-about-stats]");
    const road = about.querySelector("[data-about-road]");
    const track = about.querySelector("[data-about-road-track]");
    const lanes = about.querySelector("[data-about-lanes]");
    const lanesList = about.querySelector("[data-about-lanes-list]");

    onCatalogData(function (data) {
      const products = data.products || [];
      const counts = {};
      products.forEach(function (p) {
        if (p.category && hasText(p.category.slug)) counts[p.category.slug] = (counts[p.category.slug] || 0) + 1;
      });
      const categories = (data.categories || []).filter(function (c) {
        return c && counts[c.slug] > 0;
      }).map(function (c) {
        return { name: c.name, slug: c.slug, count: counts[c.slug] };
      });

      if (!products.length) {
        if (stats) stats.hidden = true;
        if (road) road.hidden = true;
        if (lanes) lanes.hidden = true;
        return;
      }
      if (stats) renderAboutStats(stats, products, categories);
      if (road && track) renderAboutRoad(road, track, products);
      if (lanes && lanesList) renderAboutLanes(lanes, lanesList, categories);
    });
  }

  /* ---------- Botão "farol" (.btn-beam): ondulação no clique e efeito magnético ---------- */

  const MAGNET_PX = 6;

  function beamOf(event) {
    return event.target instanceof Element ? event.target.closest(".btn-beam") : null;
  }

  function initBeamButtons() {
    document.addEventListener("click", function (event) {
      const button = beamOf(event);
      if (!button || reducedMotion.matches) return;
      const rect = button.getBoundingClientRect();
      const keyboard = event.detail === 0;
      const ripple = el("span", { class: "btn-beam__ripple", "aria-hidden": "true" });
      ripple.style.setProperty("--x", (keyboard ? rect.width / 2 : event.clientX - rect.left) + "px");
      ripple.style.setProperty("--y", (keyboard ? rect.height / 2 : event.clientY - rect.top) + "px");
      ripple.addEventListener("animationend", function () { ripple.remove(); });
      window.setTimeout(function () { ripple.remove(); }, 1000);
      (button.querySelector(".btn-beam__glow") || button).append(ripple);
    });

    /* Segue o cursor em até 6px; só com mouse/caneta e sem movimento reduzido. */
    const finePointer = window.matchMedia("(pointer: fine)");
    document.addEventListener("pointermove", function (event) {
      const button = beamOf(event);
      if (!button || event.pointerType === "touch" || !finePointer.matches || reducedMotion.matches) return;
      const rect = button.getBoundingClientRect();
      const dx = (event.clientX - rect.left) / rect.width * 2 - 1;
      const dy = (event.clientY - rect.top) / rect.height * 2 - 1;
      button.style.setProperty("--mx", (dx * MAGNET_PX).toFixed(2) + "px");
      button.style.setProperty("--my", (dy * MAGNET_PX).toFixed(2) + "px");
    });
    document.querySelectorAll(".btn-beam").forEach(function (button) {
      button.addEventListener("pointerleave", function () {
        button.style.setProperty("--mx", "0px");
        button.style.setProperty("--my", "0px");
      });
    });
  }

  /* ---------- Galeria ---------- */

  function hideSection(section) {
    section.hidden = true;
    if (!section.id) return;
    document.querySelectorAll('a[href="#' + section.id + '"]').forEach(function (a) {
      const item = a.closest("li");
      if (item) item.hidden = true;
    });
  }

  /* Largura exibida de cada formato da galeria (ver .gallery-grid em css/styles.css). */
  const GALLERY_SIZES = {
    tall: "(min-width: 1024px) 34vw, (min-width: 600px) 50vw, 100vw",
    sq: "(min-width: 1024px) 34vw, (min-width: 600px) 50vw, 100vw",
    wide: "(min-width: 1024px) 67vw, 100vw"
  };

  function initGallery() {
    const section = document.querySelector("[data-gallery-section]");
    const grid = document.querySelector("[data-gallery]");
    if (!section || !grid) return;
    const items = (Array.isArray(CFG.gallery) ? CFG.gallery : []).filter(function (item) {
      return item && hasText(item.src);
    });
    if (!items.length) {
      hideSection(section);
      return;
    }

    items.forEach(function (item) {
      const sources = [item.src].concat(Array.isArray(item.fallback) ? item.fallback.filter(hasText) : []);
      let attempt = 0;
      const layout = ["tall", "wide", "sq"].indexOf(item.layout) !== -1 ? item.layout : "sq";
      const img = el("img", {
        src: sources[0],
        srcset: hasText(item.srcset) ? item.srcset : null,
        sizes: hasText(item.srcset) ? (hasText(item.sizes) ? item.sizes : GALLERY_SIZES[layout]) : null,
        alt: hasText(item.alt) ? item.alt : "",
        loading: "lazy",
        decoding: "async",
        width: item.width || 900,
        height: item.height || 900
      });
      const figure = el("figure", { class: "shot shot--" + layout }, [img]);
      if (hasText(item.caption)) figure.append(el("figcaption", { class: "shot__caption", text: item.caption }));

      img.addEventListener("error", function () {
        attempt += 1;
        if (attempt < sources.length) {
          img.removeAttribute("srcset");
          img.removeAttribute("sizes");
          img.src = sources[attempt];
          return;
        }
        figure.remove();
        if (!grid.querySelector(".shot")) hideSection(section);
      });
      grid.append(figure);
    });
  }

  /* ---------- Avaliações ---------- */

  function formatDate(value) {
    const date = new Date(value + (/^\d{4}-\d{2}-\d{2}$/.test(value) ? "T12:00:00" : ""));
    if (isNaN(date.getTime())) return value;
    return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" });
  }

  function initReviews() {
    const box = document.querySelector("[data-reviews]");
    if (!box) return;
    const reviews = (Array.isArray(CFG.reviews) ? CFG.reviews : []).filter(function (r) {
      return r && hasText(r.author) && hasText(r.text);
    });

    if (!reviews.length) {
      box.replaceChildren(el("div", { class: "reviews-empty" }, [
        el("p", { class: "reviews-empty__title", text: "As primeiras avaliações de clientes vão aparecer aqui." }),
        waAnchor("Já comprou? Envie sua avaliação", MSG.review, "text-link", true, "reviews")
      ]));
      return;
    }

    const list = el("ul", { class: "review-list" });
    reviews.forEach(function (review) {
      const meta = el("p", { class: "review__meta" }, [el("cite", { class: "review__author", text: review.author })]);
      const details = [];
      if (hasText(review.source)) details.push(review.source);
      if (hasText(review.date)) details.push(formatDate(review.date));
      if (details.length) meta.append(el("span", { text: " · " + details.join(" · ") }));

      const figure = el("figure", { class: "review" });
      const rating = Number(review.rating);
      if (review.rating !== null && review.rating !== undefined && rating >= 1 && rating <= 5) {
        const rounded = Math.round(rating);
        figure.append(el("p", { class: "review__rating" }, [
          el("span", { "aria-hidden": "true", text: "★".repeat(rounded) + "☆".repeat(5 - rounded) }),
          el("span", { class: "sr-only", text: "Nota " + rating + " de 5" })
        ]));
      }
      figure.append(el("blockquote", { class: "review__text" }, [el("p", { text: review.text })]));
      figure.append(el("figcaption", null, [meta]));
      list.append(el("li", null, [figure]));
    });
    box.replaceChildren(list);
  }

  /* ---------- FAQ ---------- */

  function animatePanel(panel, open) {
    if (reducedMotion.matches || !panel.animate) {
      panel.hidden = !open;
      return;
    }
    if (open) {
      panel.hidden = false;
      const height = panel.scrollHeight;
      panel.animate(
        [{ height: "0px", opacity: 0 }, { height: height + "px", opacity: 1 }],
        { duration: 260, easing: "cubic-bezier(.2,.7,.2,1)" }
      );
    } else {
      const height = panel.scrollHeight;
      const animation = panel.animate(
        [{ height: height + "px", opacity: 1 }, { height: "0px", opacity: 0 }],
        { duration: 200, easing: "ease-in" }
      );
      animation.onfinish = function () {
        if (panel.getAttribute("data-open") !== "true") panel.hidden = true;
      };
    }
  }

  function initFaq() {
    const box = document.querySelector("[data-faq]");
    if (!box) return;
    const items = (Array.isArray(CFG.faq) ? CFG.faq : []).filter(function (item) {
      return item && hasText(item.question);
    });
    if (!items.length) {
      hideSection(box.closest("section"));
      return;
    }

    items.forEach(function (item, i) {
      const buttonId = "faq-pergunta-" + (i + 1);
      const panelId = "faq-resposta-" + (i + 1);
      const button = el("button", {
        type: "button",
        class: "faq-q",
        id: buttonId,
        "aria-expanded": "false",
        "aria-controls": panelId
      }, [
        el("span", { class: "faq-q__text", text: item.question }),
        el("span", { class: "faq-q__mark", "aria-hidden": "true" })
      ]);

      const inner = el("div", { class: "faq-a__inner" });
      if (hasText(item.answer)) {
        inner.append(el("p", { text: item.answer }));
      } else {
        inner.append(el("p", { class: "faq-a__pending", text: "Essa resposta depende da loja." }));
        const link = waAnchor("Confirme pelo WhatsApp", fill(MSG.faq, { PERGUNTA: item.question }), "text-link", true, "faq");
        inner.append(link);
      }
      const panel = el("div", {
        class: "faq-a",
        id: panelId,
        hidden: true
      }, [inner]);

      button.addEventListener("click", function () {
        const open = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(open));
        panel.setAttribute("data-open", String(open));
        animatePanel(panel, open);
      });

      box.append(el("div", { class: "faq-item" }, [el("h3", { class: "faq-item__heading" }, [button]), panel]));
    });
  }

  /* ---------- Contato ---------- */

  function contactRow(label, content) {
    return el("div", { class: "contact-row" }, [el("dt", { text: label }), el("dd", null, [content])]);
  }

  function initContact() {
    const list = document.querySelector("[data-contact-list]");
    if (!list) return;

    if (hasText(CFG.address)) list.append(contactRow("Endereço", document.createTextNode(CFG.address)));

    const hours = Array.isArray(CFG.hours) ? CFG.hours.filter(hasText) : (hasText(CFG.hours) ? [CFG.hours] : []);
    if (hours.length) {
      const content = hours.length === 1
        ? document.createTextNode(hours[0])
        : el("ul", { class: "contact-hours" }, hours.map(function (h) { return el("li", { text: h }); }));
      list.append(contactRow("Horário", content));
    }

    if (hasText(CFG.instagram)) {
      const handle = CFG.instagram.trim().replace(/^@/, "");
      list.append(contactRow("Instagram", el("a", {
        href: "https://www.instagram.com/" + encodeURIComponent(handle) + "/",
        target: "_blank",
        rel: "noopener",
        text: "@" + handle
      })));
    }

    if (hasText(CFG.email)) {
      list.append(contactRow("E-mail", el("a", { href: "mailto:" + CFG.email.trim(), text: CFG.email.trim() })));
    }

    const map = document.querySelector("[data-contact-map]");
    if (map && hasText(CFG.mapsEmbedUrl) && /^https:\/\//.test(CFG.mapsEmbedUrl)) {
      map.append(el("iframe", {
        src: CFG.mapsEmbedUrl,
        title: "Mapa com a localização da JampaLeds",
        loading: "lazy",
        referrerpolicy: "no-referrer-when-downgrade",
        allowfullscreen: true
      }));
      map.hidden = false;
    }
  }

  /* ---------- CTA final e botão flutuante ---------- */

  /* Acende a seção: o círculo de luz cresce (.is-lit) e, ao terminar, a camada real
     assume o estado aceso (.is-done). Ver comentário em css/styles.css. */
  function initFinalCta() {
    const cta = document.querySelector("[data-final-cta]");
    if (!cta) return;
    const lit = cta.querySelector("[data-final-cta-lit]");
    let done = false;

    function finish() {
      if (done) return;
      done = true;
      cta.classList.add("is-lit", "is-done");
    }

    function light() {
      if (reducedMotion.matches || !lit) {
        finish();
        return;
      }
      lit.addEventListener("transitionend", function (event) {
        if (event.propertyName === "clip-path") finish();
      });
      window.setTimeout(finish, 1800);
      cta.classList.add("is-lit");
    }

    if (!("IntersectionObserver" in window)) {
      finish();
      return;
    }
    const observer = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) {
        observer.disconnect();
        light();
      }
    }, { threshold: 0.35 });
    observer.observe(cta);
  }

  function initFloating() {
    const button = document.querySelector("[data-wa-float]");
    const hero = document.querySelector("[data-hero]");
    if (!button || !hero) return;
    if (!("IntersectionObserver" in window)) {
      button.classList.add("is-visible");
      return;
    }
    const blockers = [hero].concat(Array.prototype.slice.call(document.querySelectorAll("[data-float-hide]")));
    const visible = new Set();
    const observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      });
      button.classList.toggle("is-visible", visible.size === 0);
    });
    blockers.forEach(function (node) { observer.observe(node); });
  }

  /* ---------- Início ---------- */

  initStaticLinks();
  initTracking();
  initHeader();
  initKelvin();
  initHeroPhoto();
  initFinder();
  initBeamButtons();
  initAbout();
  initCatalog();
  initGallery();
  initReviews();
  initFaq();
  initContact();
  initFinalCta();
  initFloating();
})();
