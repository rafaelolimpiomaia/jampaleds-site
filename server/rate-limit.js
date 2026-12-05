// Limitadores em memória (janela deslizante simples). Nada é persistido.

export class SlidingWindowLimiter {
  constructor({ windowMs, max }) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
    this.timer = setInterval(() => this.prune(), Math.min(windowMs, 60_000));
    this.timer.unref();
  }

  recent(key, now = Date.now()) {
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  /** Verdadeiro se a chave já atingiu o limite. */
  isLimited(key) {
    return this.recent(key).length >= this.max;
  }

  /** Segundos até a tentativa mais antiga sair da janela. */
  retryAfter(key, now = Date.now()) {
    const list = this.recent(key, now);
    if (!list.length) return 0;
    return Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000));
  }

  record(key) {
    const list = this.recent(key);
    list.push(Date.now());
    this.hits.set(key, list);
  }

  /** Registra e devolve verdadeiro se ultrapassou o limite. */
  hit(key) {
    if (this.isLimited(key)) return true;
    this.record(key);
    return false;
  }

  /** Desfaz o registro mais recente da chave (ex.: tentativa que deu certo). */
  release(key) {
    const list = this.hits.get(key);
    if (!list) return;
    list.pop();
    if (!list.length) this.hits.delete(key);
  }

  reset(key) {
    this.hits.delete(key);
  }

  clear() {
    this.hits.clear();
  }

  prune() {
    const now = Date.now();
    for (const key of [...this.hits.keys()]) this.recent(key, now);
  }
}
