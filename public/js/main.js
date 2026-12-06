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
 * Avaliações: GET/POST /api/reviews; window.JampaReviews.reload() recarrega a lista.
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

  /* Preço exibível: inteiro em centavos maior que zero. Preço 0 é tratado como "sem preço". */
  function hasPrice(cents) {
    return Number.isInteger(cents) && cents > 0;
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

    /* Ano máximo: o ano atual + 1 (modelo do ano seguinte já à venda). */
    const minYear = 1950;
    const maxYear = new Date().getFullYear() + 1;
    year.max = String(maxYear);
    const yearError = document.getElementById(year.getAttribute("aria-describedby"));
    if (yearError) yearError.textContent = "Informe um ano entre " + minYear + " e " + maxYear + ".";

    const fields = [
      { input: model, valid: function (value) { return value.trim().length >= 2; } },
      {
        input: year,
        valid: function (value) {
          const n = Number(value);
          return /^\d{4}$/.test(value.trim()) && n >= minYear && n <= maxYear;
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

  /* ---------- Lista de pedido ---------- */
  /* O cliente junta produtos do catálogo e envia tudo numa mensagem só pelo WhatsApp.
     A lista fica no localStorage do navegador; nada vai para o servidor. */

  const ORDER_KEY = "jampaleds:pedido";
  const ORDER_MAX_QTY = 99;
  const ORDER_MAX_ITEMS = 60;
  const CUSTOMER_KEY = "jampaleds:cliente";

  function orderKey(product) {
    return typeof product.id === "number" ? "id:" + product.id : "nome:" + normalize(product.name);
  }

  /* Só caminhos de foto do próprio site (/uploads/...), nunca endereços externos. */
  function orderImage(path) {
    return typeof path === "string" && path.length <= 300 && /^\/uploads\/[\w./-]+$/.test(path) && path.indexOf("..") === -1 ? path : null;
  }

  function productImage(product) {
    return product.image ? orderImage(product.image.url) : null;
  }

  function createOrder() {
    const dialog = document.querySelector("[data-order-dialog]");
    const fab = document.querySelector("[data-order-fab]");
    const enabled = !!(dialog && fab);
    const painters = new WeakMap();
    let items = enabled ? loadItems() : [];
    let done = null; /* { number, link } do último pedido enviado */
    let sending = false;

    function validItem(item) {
      return item && typeof item.key === "string" && item.key.length <= 220 &&
        hasText(item.name) && item.name.length <= 200 &&
        (item.priceCents === null || hasPrice(item.priceCents)) &&
        (item.imageUrl === null || item.imageUrl === undefined || orderImage(item.imageUrl) === item.imageUrl) &&
        Number.isInteger(item.qty) && item.qty >= 1 && item.qty <= ORDER_MAX_QTY;
    }

    function loadItems() {
      try {
        const data = JSON.parse(window.localStorage.getItem(ORDER_KEY) || "[]");
        return Array.isArray(data) ? data.filter(validItem).slice(0, ORDER_MAX_ITEMS) : [];
      } catch (error) {
        return [];
      }
    }

    function saveItems() {
      try {
        window.localStorage.setItem(ORDER_KEY, JSON.stringify(items));
      } catch (error) {
        /* Sem localStorage (modo privado antigo): a lista vale só enquanto a página estiver aberta. */
      }
    }

    function find(key) {
      return items.find(function (item) { return item.key === key; }) || null;
    }

    function totalQty() {
      return items.reduce(function (sum, item) { return sum + item.qty; }, 0);
    }

    function money(cents) {
      return priceFormat.format(cents / 100);
    }

    /* Endereço público da foto: siteUrl (config.js) quando definido, senão o endereço atual do site. */
    function photoLink(path) {
      const base = hasText(CFG.siteUrl) ? CFG.siteUrl.trim().replace(/\/+$/, "") : (isHttp ? location.origin : "");
      return base ? base + path : "";
    }

    /* O botão abre direto o WhatsApp (wa.me), que só aceita texto: cada item vai numerado,
       na ordem da lista, com o link da foto do catálogo logo embaixo. */
    function message() {
      const lines = items.map(function (item, index) {
        let line = (index + 1) + ") " + item.qty + "x " + item.name;
        if (hasPrice(item.priceCents)) line += " — " + money(item.priceCents) + (item.qty > 1 ? " cada" : "");
        const link = item.imageUrl ? photoLink(item.imageUrl) : "";
        if (link) line += "\n   Foto: " + link;
        return line;
      });
      const priced = items.filter(function (item) { return hasPrice(item.priceCents); });
      const total = priced.reduce(function (sum, item) { return sum + item.priceCents * item.qty; }, 0);
      let totalText = "";
      if (total > 0) {
        totalText = "Total estimado: " + money(total) + (priced.length < items.length ? " (sem os itens sem preço)" : "") + "\n";
      }
      const template = hasText(MSG.order) ? MSG.order : "Olá! Quero fazer este pedido:\n\n{ITENS}\n{TOTAL}\nModelo/ano do veículo: ";
      return { text: fill(template, { ITENS: lines.join("\n") + "\n", TOTAL: totalText }), total: total };
    }

    function announce(text) {
      const status = dialog.querySelector("[data-order-status]");
      if (status) status.textContent = text;
    }

    function qtyButton(item, delta) {
      const label = delta > 0 ? "Aumentar quantidade de " + item.name : "Diminuir quantidade de " + item.name;
      const button = el("button", {
        type: "button",
        class: "order-qty__btn",
        "aria-label": label,
        "data-order-act": delta > 0 ? "plus" : "minus",
        "data-order-key": item.key,
        disabled: delta > 0 && item.qty >= ORDER_MAX_QTY
      }, [icon(delta > 0 ? "plus" : "minus")]);
      button.addEventListener("click", function () { setQty(item.key, item.qty + delta); });
      return button;
    }

    function renderDialog() {
      const list = dialog.querySelector("[data-order-list]");
      const active = document.activeElement;
      const focusAct = active && list.contains(active) ? active.getAttribute("data-order-act") : null;
      const focusKey = focusAct ? active.getAttribute("data-order-key") : null;

      list.replaceChildren.apply(list, items.map(function (item) {
        const remove = el("button", {
          type: "button",
          class: "order-item__remove",
          "aria-label": "Remover " + item.name + " da lista",
          "data-order-act": "remove",
          "data-order-key": item.key
        }, [icon("close")]);
        remove.addEventListener("click", function () { setQty(item.key, 0); });
        const thumb = item.imageUrl
          ? el("img", { class: "order-item__img", src: item.imageUrl, alt: "", width: "64", height: "64", loading: "lazy", decoding: "async" })
          : el("span", { class: "order-item__img order-item__img--empty", "aria-hidden": "true" });
        return el("li", { class: "order-item" }, [
          thumb,
          el("div", { class: "order-item__info" }, [
            el("p", { class: "order-item__name", text: item.name }),
            el("p", { class: "order-item__price", text: hasPrice(item.priceCents) ? money(item.priceCents) + " cada" : "Preço a confirmar" })
          ]),
          el("div", { class: "order-qty", role: "group", "aria-label": "Quantidade de " + item.name }, [
            qtyButton(item, -1),
            el("span", { class: "order-qty__value", "aria-live": "off", text: String(item.qty) }),
            qtyButton(item, 1)
          ]),
          remove
        ]);
      }));

      const empty = !items.length;
      if (!empty) done = null;
      dialog.querySelector("[data-order-empty]").hidden = !empty || !!done;
      list.hidden = empty;
      dialog.querySelector("[data-order-form]").hidden = empty;
      const donePanel = dialog.querySelector("[data-order-done]");
      donePanel.hidden = !done;
      if (done) {
        donePanel.querySelector("[data-order-done-number]").textContent = String(done.number);
        donePanel.querySelector("[data-order-done-link]").href = done.link;
      }
      const built = message();
      const totalRow = dialog.querySelector("[data-order-total-row]");
      totalRow.hidden = built.total <= 0;
      dialog.querySelector("[data-order-total]").textContent = built.total > 0 ? money(built.total) : "";

      if (focusAct) {
        let target = list.querySelector('[data-order-act="' + focusAct + '"][data-order-key="' + (window.CSS && CSS.escape ? CSS.escape(focusKey) : focusKey) + '"]');
        if (!target || target.disabled) target = empty ? dialog.querySelector("[data-order-close]") : list.querySelector("button:not([disabled])");
        if (target) target.focus();
      }
    }

    function paintButtons() {
      document.querySelectorAll("[data-order-add]").forEach(function (button) {
        const paint = painters.get(button);
        if (paint) paint();
      });
    }

    function refresh() {
      if (!enabled) return;
      const qty = totalQty();
      fab.hidden = qty === 0;
      fab.querySelector("[data-order-count]").textContent = String(qty);
      fab.setAttribute("aria-label", "Minha lista de pedido: " + qty + (qty === 1 ? " item" : " itens"));
      renderDialog();
      paintButtons();
    }

    function setQty(key, qty) {
      const item = find(key);
      if (!item) return;
      if (qty < 1) {
        items = items.filter(function (other) { return other !== item; });
        announce(item.name + " removido da lista.");
      } else {
        item.qty = Math.min(qty, ORDER_MAX_QTY);
        announce("Quantidade de " + item.name + ": " + item.qty + ".");
      }
      saveItems();
      refresh();
    }

    function add(product) {
      const key = orderKey(product);
      const item = find(key);
      if (item) {
        item.qty = Math.min(item.qty + 1, ORDER_MAX_QTY);
      } else {
        if (items.length >= ORDER_MAX_ITEMS) return;
        items.push({ key: key, name: product.name, priceCents: hasPrice(product.priceCents) ? product.priceCents : null, imageUrl: productImage(product), qty: 1 });
      }
      saveItems();
      refresh();
    }

    function open() {
      renderDialog();
      fillCustomer();
      openDialog(dialog);
    }

    /* ----- Envio do pedido: salva no site e abre o WhatsApp com cumprimento + link ----- */

    function loadCustomer() {
      try {
        const data = JSON.parse(window.localStorage.getItem(CUSTOMER_KEY) || "null");
        return data && typeof data.name === "string" ? data : null;
      } catch (error) {
        return null;
      }
    }

    function fillCustomer() {
      const form = dialog.querySelector("[data-order-form]");
      const saved = loadCustomer();
      if (!saved) return;
      if (!form.elements.name.value) form.elements.name.value = saved.name.slice(0, 60);
    }

    function setFieldError(input, text) {
      const error = document.getElementById(input.id + "-erro");
      if (error) {
        error.textContent = text || "";
        error.hidden = !text;
      }
      if (text) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }

    function setFormError(text) {
      const error = dialog.querySelector("[data-order-error]");
      error.textContent = text || "";
      error.hidden = !text;
    }

    /* Abre o WhatsApp na janela aberta no toque (evita bloqueio de pop-up); sem ela, na própria aba. */
    function goToWhatsapp(win, link) {
      if (win && !win.closed) win.location.href = link;
      else window.location.href = link;
    }

    function track() {
      if (!isHttp || !navigator.sendBeacon) return;
      try {
        navigator.sendBeacon("/api/events", JSON.stringify({ type: "whatsapp_click", context: "catalog", productId: null }));
      } catch (error) {
        /* O rastreamento nunca atrapalha o pedido. */
      }
    }

    function finish(number, link) {
      done = { number: number, link: link };
      items = [];
      saveItems();
      refresh();
      const panel = dialog.querySelector("[data-order-done]");
      if (panel) panel.focus();
    }

    /* Sem a API (site aberto como arquivo) ou produto sem código: manda a lista em texto, com links das fotos. */
    function sendAsText(win) {
      goToWhatsapp(win, waLink(message().text));
      track();
    }

    function submitOrder(event) {
      event.preventDefault();
      if (sending || !items.length) return;
      const form = event.currentTarget;
      const nameInput = form.elements.name;
      const name = nameInput.value.trim().replace(/\s+/g, " ");
      setFormError("");
      setFieldError(nameInput, name.length >= 2 ? "" : "Informe seu nome.");
      if (name.length < 2) return nameInput.focus();
      try {
        window.localStorage.setItem(CUSTOMER_KEY, JSON.stringify({ name: name }));
      } catch (error) {
        /* sem localStorage: só não lembra os dados */
      }

      const payloadItems = items.map(function (item) {
        const m = /^id:(\d+)$/.exec(item.key);
        return m ? { productId: Number(m[1]), qty: item.qty } : null;
      });
      const win = window.open("", "_blank");
      if (win) {
        try { win.opener = null; } catch (error) { /* ignora */ }
      }
      if (!isHttp || typeof window.fetch !== "function" || payloadItems.indexOf(null) !== -1) {
        sendAsText(win);
        return;
      }

      const sendButton = form.querySelector("[data-order-send]");
      const label = sendButton.querySelector("span");
      sending = true;
      sendButton.disabled = true;
      label.textContent = "Enviando pedido…";
      window.fetch("/api/carts", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ name: name, website: form.elements.website.value, items: payloadItems })
      }).then(function (response) {
        return response.json().catch(function () { return null; }).then(function (data) {
          return { ok: response.ok, status: response.status, data: data };
        });
      }).then(function (result) {
        const created = result.ok && result.data && result.data.cart;
        if (created && hasText(created.url)) {
          const template = hasText(MSG.orderLink) ? MSG.orderLink : "Olá, sou {NOME} e acabei de montar meu carrinho de compras no site da JampaLeds. Quero fechar a compra destes produtos.\n\nPedido № {NUMERO}\n{LINK}";
          const link = waLink(fill(template, { NOME: name, NUMERO: String(created.number), LINK: created.url }));
          goToWhatsapp(win, link);
          track();
          finish(created.number, link);
          return;
        }
        if (win) win.close();
        const error = result.data && result.data.error ? result.data.error : null;
        const fields = error && error.fields ? error.fields : {};
        if (fields.name) setFieldError(nameInput, fields.name);
        if (fields.name) {
          nameInput.focus();
          return;
        }
        setFormError(error && hasText(error.message) && result.status !== 400
          ? error.message
          : (fields.items || "Não foi possível enviar o pedido agora. Tente de novo em instantes."));
      }, function () {
        if (win) win.close();
        setFormError("Sem conexão com o site. Confira a internet e tente de novo.");
      }).then(function () {
        sending = false;
        sendButton.disabled = false;
        label.textContent = "Enviar pedido no WhatsApp";
      });
    }

    /* Botão "Adicionar à lista" do card. Se o produto já está na lista, abre a lista. */
    function button(product) {
      if (!enabled) return null;
      const key = orderKey(product);
      const node = el("button", { type: "button", class: "btn btn--ghost btn--sm order-add", "data-order-add": key });
      const live = el("span", { class: "sr-only", "aria-live": "polite" });
      function paint() {
        const inList = !!find(key);
        node.classList.toggle("is-in", inList);
        node.replaceChildren(icon(inList ? "check" : "plus"), el("span", { text: inList ? "Na lista · ver" : "Adicionar à lista" }));
        node.setAttribute("aria-label", inList ? product.name + " está na lista. Ver lista" : "Adicionar " + product.name + " à lista");
      }
      painters.set(node, paint);
      node.addEventListener("click", function () {
        if (find(key)) {
          open();
        } else {
          add(product);
          live.textContent = product.name + " adicionado à lista.";
          fab.classList.remove("is-bump");
          void fab.offsetWidth; /* reinicia a animação */
          fab.classList.add("is-bump");
        }
      });
      paint();
      return el("div", { class: "order-add-wrap" }, [node, live]);
    }

    /* Atualiza nome e preço com o catálogo da API e tira da lista o que não existe mais. */
    function sync(products) {
      if (!enabled || !Array.isArray(products) || !products.length) return;
      const byKey = {};
      products.forEach(function (p) { byKey[orderKey(p)] = p; });
      const before = items.length;
      items = items.filter(function (item) { return byKey[item.key]; }).map(function (item) {
        const p = byKey[item.key];
        return { key: item.key, name: p.name, priceCents: hasPrice(p.priceCents) ? p.priceCents : null, imageUrl: productImage(p), qty: item.qty };
      });
      if (items.length !== before) saveItems();
      refresh();
    }

    if (enabled) {
      fab.addEventListener("click", open);
      dialog.addEventListener("click", function (event) {
        if (event.target === dialog || event.target.closest("[data-order-close]")) closeDialog(dialog);
      });
      dialog.querySelector("[data-order-form]").addEventListener("submit", submitOrder);
      dialog.querySelector("[data-order-clear]").addEventListener("click", function () {
        items = [];
        saveItems();
        announce("Lista limpa.");
        refresh();
        const close = dialog.querySelector("[data-order-close]");
        if (close) close.focus();
      });
      window.addEventListener("storage", function (event) {
        if (event.key !== ORDER_KEY) return;
        items = loadItems();
        refresh();
      });
      refresh();
    }

    return { button: button, sync: sync, open: open };
  }

  const order = createOrder();

  /* ---------- Foto ampliada do produto ---------- */

  function openProductPhoto(product, url) {
    const dialog = document.querySelector("[data-product-photo]");
    if (!dialog || typeof dialog.showModal !== "function") return;
    const img = dialog.querySelector("[data-product-photo-img]");
    img.src = url;
    img.alt = product.image && hasText(product.image.alt) ? product.image.alt : product.name;
    dialog.querySelector("[data-product-photo-name]").textContent = product.name;
    const price = dialog.querySelector("[data-product-photo-price]");
    price.textContent = hasPrice(product.priceCents) ? priceFormat.format(product.priceCents / 100) : "";
    price.hidden = !hasPrice(product.priceCents);
    const desc = dialog.querySelector("[data-product-photo-desc]");
    desc.textContent = hasText(product.description) ? product.description : "";
    desc.hidden = !hasText(product.description);
    if (!dialog.hasAttribute("data-ready")) {
      dialog.setAttribute("data-ready", "");
      dialog.addEventListener("click", function (event) {
        if (event.target === dialog || event.target.closest("[data-photo-close]")) closeDialog(dialog);
      });
    }
    openDialog(dialog);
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

  function productMedia(product, zoomable) {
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
      /* Toque na foto (só no catálogo): abre ampliada, com nome, preço e descrição. */
      if (!zoomable) {
        media.append(img);
        return media;
      }
      const zoom = el("button", { type: "button", class: "product-zoom", "aria-label": "Ampliar foto: " + product.name, "aria-haspopup": "dialog" }, [
        img,
        el("span", { class: "product-zoom__hint" }, [icon("zoom")])
      ]);
      zoom.addEventListener("click", function () {
        openProductPhoto(product, img.currentSrc || img.src);
      });
      media.append(zoom);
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
    if (hasPrice(product.priceCents)) {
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
    const add = order.button(product);
    if (add) body.append(add);
    return body;
  }

  function renderFeatured(product) {
    return el("article", { class: "product-feature" }, [mediaWithBadges(product), productBody(product, true)]);
  }

  /* Selos técnicos lidos do NOME do produto, só quando o número está escrito nele:
     "LED 40.000LM PREMIUM" -> "40.000 LM". */
  function productBadges(name) {
    const badges = [];
    const patterns = [
      { re: /(\d{1,3}(?:\.\d{3})+|\d{3,6})\s*LM\b/gi, label: function (n) { return n + " LM"; } }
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
      productMedia(product, true),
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

  /* Dados do catálogo compartilhados com outras seções (Sobre, formulário de
     avaliação). Quem se inscreve depois da carga recebe os dados na hora. */
  const catalogListeners = [];
  let lastCatalog = null;

  function onCatalogData(listener) {
    catalogListeners.push(listener);
    if (!lastCatalog) return;
    try {
      listener(lastCatalog);
    } catch (error) {
      /* Uma seção com problema não pode derrubar o catálogo. */
    }
  }

  function publishCatalog(data) {
    lastCatalog = data;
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

  /* Categorias são auxiliares: se /api/categories falhar, o catálogo segue e as
     categorias saem dos próprios produtos (categoriesOf, em show). */
  function fetchCatalog() {
    const categoriesRequest = getJson("/api/categories").then(function (data) {
      return data && Array.isArray(data.categories) ? data.categories : null;
    }, function () {
      return null;
    });
    return Promise.all([getJson("/api/products"), categoriesRequest]).then(function (data) {
      const products = data[0] && Array.isArray(data[0].products) ? data[0].products : null;
      const categories = data[1];
      if (!products) throw new Error("Resposta inesperada da API");
      return {
        products: products.filter(function (p) { return p && hasText(p.name); }),
        categories: categories ? categories.filter(function (c) { return c && hasText(c.slug) && hasText(c.name); }) : null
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
        order.sync(data.products);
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
    const prices = products.map(function (p) { return p.priceCents; }).filter(hasPrice);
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
        hasPrice(p.priceCents) ? el("span", { class: "about-road__price", text: priceFormat.format(p.priceCents / 100) }) : null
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

  /* Card de categoria: foto real de um produto da categoria (c.cover), nome,
     contagem e o menor preço real. O nome acessível do link vem do nome e da
     linha de dados (aria-labelledby); a foto mantém o alt do produto. */
  function laneCard(c) {
    const nameId = "faixa-" + c.slug + "-nome";
    const metaId = "faixa-" + c.slug + "-dados";
    const media = productMedia(c.cover);
    media.classList.add("lane-card__photo");
    const meta = el("span", { class: "lane-card__meta", id: metaId }, [
      el("span", { class: "lane-card__count", text: c.count === 1 ? "1 produto" : intFormat.format(c.count) + " produtos" }),
      hasPrice(c.minPrice) ? el("span", { class: "lane-card__price" }, [
        "a partir de ",
        el("strong", { text: priceFormat.format(c.minPrice / 100) })
      ]) : null
    ]);
    const link = el("a", {
      class: "lane-card",
      href: "#catalogo",
      "data-category": c.slug,
      "aria-labelledby": nameId + " " + metaId
    }, [
      el("span", { class: "lane-card__media" }, [media, el("span", { class: "lane-card__beam", "aria-hidden": "true" })]),
      el("span", { class: "lane-card__body" }, [
        el("span", { class: "lane-card__name", id: nameId, text: c.name }),
        meta,
        el("span", { class: "lane-card__go", "aria-hidden": "true" }, ["Ver no catálogo", icon("arrow")])
      ])
    ]);
    link.addEventListener("click", function () {
      if (window.JampaCatalog && window.JampaCatalog.filterCategory) window.JampaCatalog.filterCategory(c.slug);
    });
    return el("li", null, [link]);
  }

  function renderAboutLanes(box, list, categories) {
    if (!categories.length) {
      box.hidden = true;
      return;
    }
    list.replaceChildren.apply(list, categories.map(laneCard));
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
      /* Por categoria: contagem, menor preço real (> 0) e a foto de capa. Os
         produtos já chegam com os destaques primeiro, então o primeiro com foto
         é um destaque sempre que houver. */
      const groups = {};
      products.forEach(function (p) {
        if (!p.category || !hasText(p.category.slug)) return;
        const g = groups[p.category.slug] || (groups[p.category.slug] = { count: 0, minPrice: null, cover: null, first: p });
        g.count += 1;
        if (hasPrice(p.priceCents) && (g.minPrice === null || p.priceCents < g.minPrice)) g.minPrice = p.priceCents;
        if (!g.cover && p.image && hasText(p.image.url)) g.cover = p;
      });
      const categories = (data.categories || []).filter(function (c) {
        return c && groups[c.slug];
      }).map(function (c) {
        const g = groups[c.slug];
        return { name: c.name, slug: c.slug, count: g.count, minPrice: g.minPrice, cover: g.cover || g.first };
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

  /* ---------- Avaliações ----------
     Lista, resumo e formulário vêm de GET/POST /api/reviews. Sem a API (file://,
     servidor fora do ar ou resposta inesperada), fica o convite pelo WhatsApp e
     o formulário não é oferecido. Texto do cliente entra só com textContent. */

  const REVIEWS_PAGE = 12;
  const REVIEW_MAX_PHOTOS = 3;
  const REVIEW_AUTHOR_MAX = 60;
  const REVIEW_COMMENT_MAX = 1000;
  const REVIEW_PHOTO_MAX_PX = 1280;
  const REVIEW_PHOTO_QUALITY = 0.82;
  /* Mesmas regras do servidor (server/catalog.js e server/reviews.js). */
  const CONTROL_RE = /[\u0000-\u001f\u007f]/;
  const CONTROL_EXCEPT_LINES_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/;
  const VISIBLE_RE = /[^\s\p{Z}\p{Cc}\p{Cf}\p{M}ᅟᅠ⠀ㅤﾠ]/u;
  const CONTROL_MESSAGE = "Remova os caracteres de controle (invisíveis) do texto.";
  const averageFormat = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  function formatDate(value) {
    const date = new Date(value + (/^\d{4}-\d{2}-\d{2}$/.test(value) ? "T12:00:00" : ""));
    if (isNaN(date.getTime())) return value;
    return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" });
  }

  function reviewCountText(n) {
    return n === 1 ? "1 avaliação" : intFormat.format(n) + " avaliações";
  }

  function validReview(review) {
    return !!review && hasText(review.author) && Number.isInteger(review.rating) && review.rating >= 1 && review.rating <= 5;
  }

  /* Só caminhos do próprio site (ex.: /uploads/reviews/1-ab12cd34.webp). */
  function localUrl(url) {
    return hasText(url) && /^\/(?!\/)/.test(url);
  }

  function emptyDistribution() {
    return { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  }

  function averageOf(distribution, count) {
    if (!count) return null;
    let sum = 0;
    for (let n = 1; n <= 5; n += 1) sum += n * distribution[n];
    return Math.round((sum / count) * 10) / 10;
  }

  function readSummary(summary) {
    const distribution = emptyDistribution();
    const source = summary && summary.distribution ? summary.distribution : {};
    for (let n = 1; n <= 5; n += 1) {
      const value = Number(source[n]);
      distribution[n] = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }
    const count = Number.isInteger(summary.count) && summary.count > 0 ? summary.count : 0;
    const average = typeof summary.average === "number" && summary.average >= 1 && summary.average <= 5
      ? summary.average
      : averageOf(distribution, count);
    return { count: count, average: average, distribution: distribution };
  }

  function fetchReviews(offset) {
    return getJson("/api/reviews?limit=" + REVIEWS_PAGE + "&offset=" + offset).then(function (data) {
      if (!data || !Array.isArray(data.reviews) || !data.summary || typeof data.summary !== "object") {
        throw new Error("Resposta inesperada da API");
      }
      return { reviews: data.reviews.filter(validReview), summary: readSummary(data.summary), hasMore: data.hasMore === true };
    });
  }

  /* Resolve com { ok, status, data }; rejeita só em falha de rede. */
  function postReview(payload) {
    return window.fetch("/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    }).then(function (response) {
      const body = typeof response.json === "function"
        ? response.json().catch(function () { return null; })
        : Promise.resolve(null);
      return body.then(function (data) {
        return { ok: response.ok, status: response.status, data: data };
      });
    });
  }

  /* Quantas fotos novas cabem: aceita só imagens e até completar o limite. */
  function limitPhotos(current, files, max) {
    const list = Array.prototype.slice.call(files || []);
    const images = list.filter(function (file) { return file && /^image\//.test(file.type || ""); });
    const room = Math.max(0, max - current);
    return {
      accepted: images.slice(0, room),
      ignored: Math.max(0, images.length - room),
      notImage: list.length - images.length
    };
  }

  function readAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(reader.error || new Error("Falha ao ler a foto")); };
      reader.readAsDataURL(file);
    });
  }

  /* Reduz para no máximo 1280 px e converte em WebP 0.82 (JPEG se o navegador
     não gerar WebP). Devolve uma URL data:, que a CSP aceita na pré-visualização. */
  function resizeImage(file) {
    return readAsDataUrl(file).then(function (source) {
      return new Promise(function (resolve, reject) {
        const img = new Image();
        img.onload = function () {
          const width = img.naturalWidth;
          const height = img.naturalHeight;
          if (!width || !height) {
            reject(new Error("Foto vazia"));
            return;
          }
          const scale = Math.min(1, REVIEW_PHOTO_MAX_PX / Math.max(width, height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Canvas indisponível"));
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          let data = canvas.toDataURL("image/webp", REVIEW_PHOTO_QUALITY);
          if (data.indexOf("data:image/webp") !== 0) {
            /* JPEG não tem transparência: fundo branco no lugar do preto. */
            ctx.globalCompositeOperation = "destination-over";
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            data = canvas.toDataURL("image/jpeg", REVIEW_PHOTO_QUALITY);
          }
          resolve(data);
        };
        img.onerror = function () { reject(new Error("Foto ilegível")); };
        img.src = source;
      });
    });
  }

  function openDialog(dialog) {
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  }

  function closeDialog(dialog) {
    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  }

  function isDialogOpen(dialog) {
    return dialog.hasAttribute("open");
  }

  function starIcons(count, className) {
    const box = el("span", { class: className, "aria-hidden": "true" });
    for (let i = 0; i < count; i += 1) box.append(icon("star"));
    return box;
  }

  /* Estrelas de uma nota inteira: acesas + apagadas, com o texto para leitores de tela. */
  function ratingStars(rating, className) {
    return el("span", { class: "stars " + className }, [
      starIcons(rating, "stars__on"),
      starIcons(5 - rating, "stars__off"),
      el("span", { class: "sr-only", text: "Nota " + rating + " de 5" })
    ]);
  }

  /* Resumo: média grande, estrelas proporcionais, total e barras de 5 a 1. */
  function reviewSummary(summary, action) {
    const average = summary.average === null ? null : averageFormat.format(summary.average);
    const meter = el("span", { class: "stars-meter", "aria-hidden": "true" }, [
      starIcons(5, "stars-meter__base"),
      starIcons(5, "stars-meter__fill")
    ]);
    meter.style.setProperty("--v", String(summary.average === null ? 0 : summary.average / 5));

    const score = el("div", { class: "reviews-score" }, [
      el("p", { class: "reviews-score__value" }, [
        el("span", { "aria-hidden": "true", text: average || "–" }),
        el("span", { class: "sr-only", text: average ? "Média " + average + " de 5" : "Sem média" })
      ]),
      meter,
      el("p", { class: "reviews-score__count", text: reviewCountText(summary.count) })
    ]);

    const rows = [];
    for (let n = 5; n >= 1; n -= 1) {
      const value = summary.distribution[n];
      const bar = el("span", { class: "reviews-dist__bar", "aria-hidden": "true" }, [el("span", { class: "reviews-dist__fill" })]);
      bar.style.setProperty("--v", String(summary.count ? value / summary.count : 0));
      rows.push(el("li", { class: "reviews-dist__row", "data-stars": n }, [
        el("span", { class: "reviews-dist__label" }, [
          String(n),
          icon("star"),
          el("span", { class: "sr-only", text: n === 1 ? " estrela:" : " estrelas:" })
        ]),
        bar,
        el("span", { class: "reviews-dist__count" }, [
          intFormat.format(value),
          el("span", { class: "sr-only", text: value === 1 ? " avaliação" : " avaliações" })
        ])
      ]));
    }

    const box = el("div", { class: "reviews-summary" }, [
      score,
      el("ul", { class: "reviews-dist", "aria-label": "Distribuição das notas" }, rows)
    ]);
    if (action) box.append(el("div", { class: "reviews-summary__action" }, [action]));
    return box;
  }

  function reviewCard(review, openPhoto) {
    const author = review.author.trim();
    const card = el("article", { class: "review-card", tabindex: "-1", "data-review-id": review.id });
    card.append(el("header", { class: "review-card__head" }, [
      el("h3", { class: "review-card__author", text: author }),
      ratingStars(review.rating, "review-card__stars")
    ]));
    if (review.product && hasText(review.product.name)) {
      card.append(el("p", { class: "review-card__product" }, [
        el("span", { class: "sr-only", text: "Produto: " }),
        review.product.name.trim()
      ]));
    }
    if (hasText(review.comment)) {
      card.append(el("p", { class: "review-card__comment", text: review.comment.trim() }));
    }

    const images = (Array.isArray(review.images) ? review.images : []).filter(function (image) {
      return image && localUrl(image.url);
    }).slice(0, REVIEW_MAX_PHOTOS);
    if (images.length) {
      const list = el("ul", { class: "review-card__photos", "aria-label": "Fotos de " + author });
      images.forEach(function (image, i) {
        const label = "Foto " + (i + 1) + " de " + author;
        const link = el("a", {
          class: "review-card__photo",
          href: image.url,
          target: "_blank",
          rel: "noopener",
          "aria-label": "Ampliar " + label.charAt(0).toLowerCase() + label.slice(1)
        });
        const img = el("img", { src: image.url, alt: "", loading: "lazy", decoding: "async", width: 160, height: 160 });
        const item = el("li", null, [link]);
        img.addEventListener("error", function () { item.remove(); }, { once: true });
        link.append(img);
        link.addEventListener("click", function (event) {
          if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && openPhoto(image.url, label)) {
            event.preventDefault();
          }
        });
        list.append(item);
      });
      card.append(list);
    }

    if (hasText(review.createdAt)) {
      card.append(el("p", { class: "review-card__date" }, [
        el("time", { datetime: review.createdAt, text: formatDate(review.createdAt) })
      ]));
    }
    return el("li", { class: "review-list__item" }, [card]);
  }

  /* Convite da seção sem avaliações. withForm: a API está no ar e o formulário
     é oferecido; senão, o relato vai pelo WhatsApp. */
  function reviewsInvite(withForm, openButton) {
    const steps = withForm
      ? [
        ["Comprou", "Escolheu o LED na JampaLeds."],
        ["Instalou", "Colocou no carro, na moto ou em outro veículo."],
        ["Avalia aqui", "Dá a nota, conta como ficou e, se quiser, manda fotos."]
      ]
      : [
        ["Comprou", "Escolheu o LED na JampaLeds."],
        ["Instalou", "Colocou no carro, na moto ou em outro veículo."],
        ["Conta como ficou", "Manda pelo WhatsApp o produto, o veículo e o que achou."]
      ];
    return el("div", { class: "reviews-empty" }, [
      el("div", { class: "reviews-empty__intro" }, [
        el("p", {
          class: "reviews-empty__title",
          text: withForm ? "Seja o primeiro a avaliar a JampaLeds." : "A JampaLeds está reunindo as primeiras avaliações de clientes."
        }),
        el("p", {
          class: "reviews-empty__text",
          text: withForm
            ? "Ainda não há avaliações publicadas. Se você já comprou, conte como ficou no seu veículo."
            : "Ainda não há avaliações publicadas aqui. Se você já comprou, o seu relato pode ser um dos primeiros."
        })
      ]),
      el("ol", { class: "reviews-steps", "aria-label": "Como enviar sua avaliação" }, steps.map(function (step, i) {
        return el("li", { class: "reviews-steps__item" }, [
          el("span", { class: "reviews-steps__num", "aria-hidden": "true", text: String(i + 1) }),
          el("span", { class: "reviews-steps__title", text: step[0] }),
          el("span", { class: "reviews-steps__text", text: step[1] })
        ]);
      })),
      withForm ? openButton : waAnchor("Enviar minha avaliação", MSG.review, "btn btn--primary btn--wa reviews-empty__cta", true, "reviews")
    ]);
  }

  /* Opções do <select> de produto: só produtos ativos da API (id inteiro),
     agrupados por categoria na ordem do catálogo, nomes em ordem alfabética. */
  function productOptions(select, data) {
    const products = (data && Array.isArray(data.products) ? data.products : []).filter(function (p) {
      return p && Number.isInteger(p.id) && p.id > 0 && hasText(p.name) && p.active !== false;
    });
    const current = select.value;
    const groups = [];
    const bySlug = {};
    function group(slug, name) {
      if (!bySlug[slug]) {
        bySlug[slug] = { name: name, items: [] };
        groups.push(bySlug[slug]);
      }
      return bySlug[slug];
    }
    (data && Array.isArray(data.categories) ? data.categories : []).forEach(function (c) {
      if (c && hasText(c.slug) && hasText(c.name)) group(c.slug, c.name);
    });
    products.forEach(function (p) {
      const category = p.category && hasText(p.category.slug) ? p.category : null;
      (category ? group(category.slug, category.name) : group("", "Outros")).items.push(p);
    });

    const used = groups.filter(function (g) { return g.items.length; });
    const options = [el("option", { value: "", text: products.length ? "Escolha o produto" : "Nenhum produto disponível no momento" })];
    used.forEach(function (g) {
      const items = g.items.slice().sort(function (a, b) {
        return a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" });
      }).map(function (p) {
        return el("option", { value: p.id, text: p.name.trim() });
      });
      if (used.length === 1 && g === bySlug[""]) options.push.apply(options, items);
      else options.push(el("optgroup", { label: g.name.trim() }, items));
    });
    select.replaceChildren.apply(select, options);
    select.value = current;
    if (select.value !== current) select.value = "";
  }

  /* Formulário "Avaliar produto" (dentro de <dialog>). onCreated(review) recebe
     a avaliação publicada; api.resizeImage pode ser trocado nos testes. */
  function initReviewForm(dialog, api, onCreated) {
    const form = dialog.querySelector("[data-review-form]");
    if (!form) return null;
    const name = form.querySelector("#review-nome");
    const product = form.querySelector("#review-produto");
    const ratingGroup = form.querySelector("[data-rating]");
    const radios = Array.prototype.slice.call(form.querySelectorAll('input[name="rating"]'));
    const ratingText = form.querySelector("[data-rating-text]");
    const comment = form.querySelector("#review-comentario");
    const counter = form.querySelector("#review-comentario-contador");
    const photosInput = form.querySelector("#review-fotos");
    const photosAdd = form.querySelector("[data-review-photos-add]");
    const photosList = form.querySelector("[data-review-photos]");
    const photosCount = form.querySelector("[data-review-photos-count]");
    const website = form.querySelector("#review-website");
    const submit = form.querySelector("[data-review-submit]");
    const status = form.querySelector("[data-review-form-status]");
    if (!name || !product || !ratingGroup || radios.length !== 5 || !comment || !photosInput || !photosList || !submit) return null;

    const submitLabel = submit.textContent;
    const fields = {
      author: { input: name, focus: name },
      productId: { input: product, focus: product },
      rating: { input: ratingGroup, focus: radios[0] },
      comment: { input: comment, focus: comment },
      images: { input: photosInput, focus: photosInput }
    };
    Object.keys(fields).forEach(function (key) {
      const ids = (fields[key].input.getAttribute("aria-describedby") || "").split(/\s+/);
      fields[key].error = document.getElementById(ids[ids.length - 1]);
    });

    let photos = [];
    let pending = Promise.resolve();
    let sending = false;
    let hoverValue = 0;
    let opener = null;

    function rating() {
      const checked = radios.filter(function (r) { return r.checked; })[0];
      return checked ? Number(checked.value) : 0;
    }

    function paintStars() {
      const value = hoverValue || rating();
      radios.forEach(function (radio) {
        radio.parentNode.classList.toggle("is-on", Number(radio.value) <= value);
      });
      if (ratingText) ratingText.textContent = value ? value + " de 5" : "Escolha de 1 a 5 estrelas";
    }

    function updateCounter() {
      if (counter) counter.textContent = comment.value.replace(/\r\n?/g, "\n").length + " de " + REVIEW_COMMENT_MAX + " caracteres";
    }

    function setStatus(text) {
      if (status) status.textContent = text || "";
    }

    function setError(key, message) {
      const field = fields[key];
      if (!field) return;
      if (message) field.input.setAttribute("aria-invalid", "true");
      else field.input.removeAttribute("aria-invalid");
      if (field.error) {
        field.error.textContent = message || "";
        field.error.hidden = !message;
      }
    }

    function check() {
      const errors = {};
      const author = name.value.trim();
      if (!author) errors.author = "Informe o seu nome.";
      else if (CONTROL_RE.test(author)) errors.author = CONTROL_MESSAGE;
      else if (!VISIBLE_RE.test(author)) errors.author = "O nome precisa ter pelo menos um caractere visível.";
      else if (author.length < 2 || author.length > REVIEW_AUTHOR_MAX) errors.author = "O nome deve ter de 2 a " + REVIEW_AUTHOR_MAX + " caracteres.";

      if (!/^[1-9]\d*$/.test(product.value)) errors.productId = "Escolha um produto da lista.";
      if (!rating()) errors.rating = "Escolha uma nota de 1 a 5 estrelas.";

      const text = comment.value.replace(/\r\n?/g, "\n");
      if (CONTROL_EXCEPT_LINES_RE.test(text)) errors.comment = CONTROL_MESSAGE;
      else if (text.trim().length > REVIEW_COMMENT_MAX) errors.comment = "O comentário deve ter até " + REVIEW_COMMENT_MAX + " caracteres.";

      if (photos.length > REVIEW_MAX_PHOTOS) errors.images = "Envie no máximo " + REVIEW_MAX_PHOTOS + " fotos.";
      return errors;
    }

    function showErrors(errors) {
      const keys = Object.keys(fields);
      keys.forEach(function (key) { setError(key, errors[key]); });
      const invalid = keys.filter(function (key) { return errors[key]; });
      if (invalid.length) {
        setStatus(invalid.length === 1 ? "Corrija 1 campo para enviar." : "Corrija " + invalid.length + " campos para enviar.");
        const field = fields[invalid[0]];
        (invalid[0] === "rating" ? (radios[rating() - 1] || radios[0]) : field.focus).focus();
      }
      return invalid.length;
    }

    /* Depois do primeiro erro, o campo é revalidado enquanto a pessoa corrige. */
    function recheck(key) {
      if (fields[key].input.getAttribute("aria-invalid") === "true") setError(key, check()[key]);
    }

    name.addEventListener("input", function () { recheck("author"); });
    product.addEventListener("change", function () { recheck("productId"); });
    comment.addEventListener("input", function () {
      updateCounter();
      recheck("comment");
    });

    /* Estrelas: radios nativos. Setas, Home e End mudam a nota sem dar a volta. */
    ratingGroup.addEventListener("change", function () {
      paintStars();
      recheck("rating");
    });
    ratingGroup.addEventListener("keydown", function (event) {
      const target = event.target;
      if (radios.indexOf(target) === -1) return;
      const current = Number(target.value);
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(5, current + 1);
      else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(1, current - 1);
      else if (event.key === "Home") next = 1;
      else if (event.key === "End") next = 5;
      if (next === null) return;
      event.preventDefault();
      const radio = radios[next - 1];
      radio.focus();
      if (!radio.checked) {
        radio.checked = true;
        radio.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    ratingGroup.addEventListener("mouseover", function (event) {
      const label = event.target.closest ? event.target.closest(".rating-input__star") : null;
      const radio = label ? label.querySelector("input") : null;
      hoverValue = radio ? Number(radio.value) : 0;
      paintStars();
    });
    ratingGroup.addEventListener("mouseleave", function () {
      hoverValue = 0;
      paintStars();
    });

    /* ---- Fotos ---- */

    function renderPhotos() {
      photosList.replaceChildren();
      photos.forEach(function (photo, i) {
        const item = el("li", { class: "review-photos__item" });
        if (photo.data) {
          item.append(el("img", { src: photo.data, alt: "Foto " + (i + 1) + " selecionada", width: 96, height: 96 }));
          const remove = el("button", {
            type: "button",
            class: "review-photos__remove",
            "aria-label": "Remover foto " + (i + 1),
            text: "×"
          });
          remove.addEventListener("click", function () {
            photos.splice(photos.indexOf(photo), 1);
            renderPhotos();
            setError("images", "");
            const buttons = photosList.querySelectorAll(".review-photos__remove");
            (buttons[Math.min(i, buttons.length - 1)] || photosInput).focus();
          });
          item.append(remove);
        } else {
          item.classList.add("is-loading");
          item.append(el("span", { class: "review-photos__wait", text: "Preparando…" }));
        }
        photosList.append(item);
      });
      photosList.hidden = !photos.length;
      const full = photos.length >= REVIEW_MAX_PHOTOS;
      photosInput.disabled = full;
      if (photosAdd) photosAdd.classList.toggle("is-disabled", full);
      if (photosCount) photosCount.textContent = photos.length + " de " + REVIEW_MAX_PHOTOS + " fotos";
    }

    function addFiles(files) {
      const pick = limitPhotos(photos.length, files, REVIEW_MAX_PHOTOS);
      const notes = [];
      if (pick.notImage) notes.push("Escolha apenas arquivos de imagem.");
      if (pick.ignored) notes.push("Você pode enviar até " + REVIEW_MAX_PHOTOS + " fotos; as demais foram ignoradas.");
      let failed = 0;
      const jobs = pick.accepted.map(function (file) {
        const photo = { data: null };
        photos.push(photo);
        return Promise.resolve().then(function () {
          return api.resizeImage(file);
        }).then(function (data) {
          if (typeof data !== "string" || !/^data:image\/(webp|jpeg|png);base64,/.test(data)) throw new Error("Formato inesperado");
          photo.data = data;
        }).catch(function () {
          const index = photos.indexOf(photo);
          if (index !== -1) photos.splice(index, 1);
          failed += 1;
        });
      });
      renderPhotos();
      setError("images", "");
      if (fields.images.error && notes.length) {
        fields.images.error.textContent = notes.join(" ");
        fields.images.error.hidden = false;
      }
      const done = Promise.all(jobs).then(function () {
        renderPhotos();
        if (failed) {
          notes.push(failed === 1 ? "Não foi possível abrir 1 foto. Tente outra imagem." : "Não foi possível abrir " + failed + " fotos. Tente outras imagens.");
          if (fields.images.error) {
            fields.images.error.textContent = notes.join(" ");
            fields.images.error.hidden = false;
          }
        }
      });
      pending = Promise.all([pending, done]);
      return done;
    }

    photosInput.addEventListener("change", function () {
      const files = Array.prototype.slice.call(photosInput.files || []);
      if (files.length) addFiles(files);
      try {
        photosInput.value = "";
      } catch (error) {
        /* Alguns navegadores antigos não deixam limpar o campo de arquivo. */
      }
    });

    /* ---- Envio ---- */

    function setBusy(busy) {
      submit.disabled = busy;
      submit.textContent = busy ? "Enviando…" : submitLabel;
      if (busy) form.setAttribute("aria-busy", "true");
      else form.removeAttribute("aria-busy");
    }

    const SERVER_MESSAGES = {
      403: "Não foi possível confirmar o envio por esta página. Recarregue a página e tente de novo.",
      413: "As fotos ficaram grandes demais. Remova uma foto ou escolha outra imagem.",
      415: "Formato de foto não aceito. Use JPEG, PNG ou WebP.",
      429: "Você enviou muitas avaliações em pouco tempo. Aguarde alguns minutos e tente de novo."
    };

    function handleFailure(result) {
      const error = result.data && result.data.error ? result.data.error : null;
      if (result.status === 400 && error && error.code === "VALIDATION" && error.fields && typeof error.fields === "object") {
        const known = {};
        let unknown = false;
        Object.keys(error.fields).forEach(function (key) {
          if (fields[key]) known[key] = String(error.fields[key]);
          else unknown = true;
        });
        if (Object.keys(known).length) showErrors(known);
        if (unknown) setStatus("Não foi possível enviar a avaliação. Recarregue a página e tente de novo.");
        return;
      }
      if (result.status === 413 || result.status === 415) setError("images", SERVER_MESSAGES[result.status]);
      setStatus(SERVER_MESSAGES[result.status] || "Algo deu errado no servidor. Tente de novo em instantes.");
    }

    function reset() {
      form.reset();
      photos = [];
      hoverValue = 0;
      renderPhotos();
      paintStars();
      updateCounter();
      Object.keys(fields).forEach(function (key) { setError(key, ""); });
      setStatus("");
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      if (sending) return;
      setStatus("");
      if (showErrors(check())) return;
      sending = true;
      setBusy(true);
      pending.then(function () {
        const text = comment.value.replace(/\r\n?/g, "\n").trim();
        return postReview({
          author: name.value.trim(),
          productId: Number(product.value),
          rating: rating(),
          comment: text || null,
          images: photos.filter(function (p) { return p.data; }).map(function (p) { return p.data; }),
          website: website ? website.value : ""
        });
      }).then(function (result) {
        if (result.ok) {
          const review = result.data && validReview(result.data.review) ? result.data.review : null;
          reset();
          close(false);
          onCreated(review);
          return;
        }
        handleFailure(result);
      }, function () {
        setStatus("Sem conexão com o servidor. Verifique a internet e tente de novo.");
      }).then(function () {
        sending = false;
        setBusy(false);
      });
    });

    function open(trigger) {
      opener = trigger || null;
      openDialog(dialog);
      name.focus();
    }

    function close(restoreFocus) {
      closeDialog(dialog);
      if (restoreFocus !== false && opener && opener.isConnected) opener.focus();
    }

    dialog.querySelectorAll("[data-review-close]").forEach(function (button) {
      button.addEventListener("click", function () { close(true); });
    });
    dialog.addEventListener("cancel", function () {
      if (opener && opener.isConnected) window.setTimeout(function () { opener.focus(); }, 0);
    });

    renderPhotos();
    paintStars();
    updateCounter();
    onCatalogData(function (data) { productOptions(product, data); });

    return { open: open, close: close, addFiles: addFiles, isOpen: function () { return isDialogOpen(dialog); } };
  }

  function initReviews() {
    const box = document.querySelector("[data-reviews]");
    if (!box) return;
    const notice = document.querySelector("[data-reviews-notice]");
    const dialog = document.querySelector("[data-review-dialog]");
    const photoDialog = document.querySelector("[data-review-photo]");
    const photoImg = photoDialog ? photoDialog.querySelector("[data-photo-img]") : null;
    const state = { reviews: [], summary: null, hasMore: false, loadingMore: false };
    const view = { list: null, more: null, moreStatus: null };
    const api = {
      resizeImage: resizeImage,
      limitPhotos: limitPhotos,
      maxPhotos: REVIEW_MAX_PHOTOS,
      reload: load,
      form: null
    };
    window.JampaReviews = api;

    function openPhoto(url, label) {
      if (!photoDialog || !photoImg || typeof photoDialog.showModal !== "function") return false;
      photoImg.src = url;
      photoImg.alt = label;
      openDialog(photoDialog);
      return true;
    }

    if (photoDialog) {
      photoDialog.addEventListener("click", function (event) {
        if (event.target === photoDialog || event.target.closest("[data-photo-close]")) closeDialog(photoDialog);
      });
    }

    function openButton(className) {
      const button = el("button", { type: "button", class: className, "aria-haspopup": "dialog", "aria-controls": dialog.id || null });
      button.append(icon("star"), el("span", { text: "Avaliar produto" }));
      button.addEventListener("click", function () {
        if (notice) notice.textContent = "";
        api.form.open(button);
      });
      return button;
    }

    function setNotice(text) {
      if (!notice) return;
      notice.textContent = text;
      if (text) notice.focus();
    }

    function renderUnavailable() {
      box.removeAttribute("aria-busy");
      box.replaceChildren(reviewsInvite(false));
    }

    function renderEmpty() {
      box.replaceChildren(reviewsInvite(true, openButton("btn btn--primary reviews-empty__cta")));
    }

    function updateMore() {
      if (!view.more) return;
      view.more.hidden = !state.hasMore;
      view.more.disabled = state.loadingMore;
      view.more.textContent = state.loadingMore ? "Carregando…" : "Ver mais avaliações";
    }

    function renderList() {
      if (!state.summary.count && !state.reviews.length) {
        renderEmpty();
        return;
      }
      view.list = el("ul", { class: "review-list", "aria-label": "Avaliações publicadas" }, state.reviews.map(function (review) {
        return reviewCard(review, openPhoto);
      }));
      view.more = el("button", { type: "button", class: "btn btn--ghost reviews-more__btn", "data-reviews-more": true });
      view.more.addEventListener("click", loadMore);
      view.moreStatus = el("p", { class: "reviews-more__status", role: "status" });
      updateMore();
      box.replaceChildren(
        reviewSummary(state.summary, openButton("btn btn--primary reviews-open")),
        view.list,
        el("div", { class: "reviews-more" }, [view.more, view.moreStatus])
      );
    }

    function loadMore() {
      if (state.loadingMore || !state.hasMore) return;
      state.loadingMore = true;
      if (view.moreStatus) view.moreStatus.textContent = "";
      updateMore();
      fetchReviews(state.reviews.length).then(function (page) {
        const known = {};
        state.reviews.forEach(function (r) { known[r.id] = true; });
        const fresh = page.reviews.filter(function (r) { return !known[r.id]; });
        state.reviews = state.reviews.concat(fresh);
        state.hasMore = page.hasMore && fresh.length > 0;
        const cards = fresh.map(function (review) { return reviewCard(review, openPhoto); });
        cards.forEach(function (card) { view.list.append(card); });
        if (cards.length) cards[0].querySelector(".review-card").focus();
        if (view.moreStatus) {
          view.moreStatus.textContent = fresh.length === 1 ? "Mais 1 avaliação carregada." : "Mais " + fresh.length + " avaliações carregadas.";
        }
      }, function () {
        if (view.moreStatus) view.moreStatus.textContent = "Não foi possível carregar mais avaliações. Tente de novo.";
      }).then(function () {
        state.loadingMore = false;
        updateMore();
      });
    }

    function created(review) {
      if (!review) {
        load().then(function () { setNotice("Obrigado! Sua avaliação foi publicada."); });
        return;
      }
      const summary = state.summary || { count: 0, average: null, distribution: emptyDistribution() };
      summary.distribution[review.rating] += 1;
      summary.count += 1;
      summary.average = averageOf(summary.distribution, summary.count);
      state.summary = summary;
      state.reviews = [review].concat(state.reviews.filter(function (r) { return r.id !== review.id; }));
      renderList();
      setNotice("Obrigado! Sua avaliação foi publicada.");
    }

    function load() {
      if (!isHttp || typeof window.fetch !== "function" || !dialog) {
        renderUnavailable();
        return Promise.resolve();
      }
      box.setAttribute("aria-busy", "true");
      return fetchReviews(0).then(function (page) {
        if (!api.form) api.form = initReviewForm(dialog, api, created);
        if (!api.form) throw new Error("Formulário de avaliação ausente");
        state.reviews = page.reviews;
        state.summary = page.summary;
        state.hasMore = page.hasMore;
        state.loadingMore = false;
        box.removeAttribute("aria-busy");
        renderList();
      }).catch(function () {
        renderUnavailable();
      });
    }

    load();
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
