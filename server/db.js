// Conexão SQLite (node:sqlite) e esquema do banco. Sem seed de produtos/categorias.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDbPath } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  category_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
  description TEXT,
  specs TEXT,
  image_path TEXT,
  image_alt TEXT,
  featured INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_admin ON sessions(admin_id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  context TEXT,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_type_date ON events(type, created_at);
CREATE INDEX IF NOT EXISTS idx_events_product ON events(product_id);
`;

/** Remove acentos e passa para minúsculas (usado na busca e nos slugs). */
export function normalizeText(value) {
  if (value == null) return '';
  return String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Chave de ordenação por nome, na ordem do português (Água, Alfa, bola, Écran, Zebra):
 * o nome sem acento e em minúsculas, e depois o nome com acento para desempatar.
 */
export function sortKey(value) {
  if (value == null) return '';
  // Mesma ordem do localeCompare('pt-BR') usado no painel.
  return normalizeText(value) + '\u0000' + String(value).normalize('NFD').toLowerCase();
}

/** Texto pesquisável das specs (JSON array de strings): os itens separados por espaço. */
export function specsText(raw) {
  if (!raw) return '';
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.map(String).join(' ') : '';
  } catch {
    return '';
  }
}

export function nowIso() {
  return new Date().toISOString();
}

/** Migrações idempotentes: só alteram o esquema quando a mudança ainda não foi aplicada. */
function migrate(db) {
  const columns = db.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
  if (!columns.includes('price_cents')) db.exec('ALTER TABLE products ADD COLUMN price_cents INTEGER NULL');
  // Referência do item no catálogo importado (n). ALTER TABLE não aceita UNIQUE: vai num índice.
  if (!columns.includes('source_ref')) db.exec('ALTER TABLE products ADD COLUMN source_ref TEXT NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_source_ref ON products(source_ref)');
  // Alt igual ao nome vira NULL: o JSON usa o nome atual como alt padrão (acompanha renomeações).
  db.exec('UPDATE products SET image_alt = NULL WHERE image_alt = name');
  // Avaliações de clientes (sem IP, e-mail ou telefone). product_name guarda o nome no momento do envio.
  db.exec(`
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY,
      author TEXT NOT NULL,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_created ON reviews(created_at);
    CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
    CREATE TABLE IF NOT EXISTS review_images (
      id INTEGER PRIMARY KEY,
      review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_review_images_review ON review_images(review_id);
  `);
}

export function openDatabase(dbPath = getDbPath()) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  // Função usada nas buscas sem acento: jl_norm(texto).
  db.function('jl_norm', { deterministic: true }, (value) => normalizeText(value));
  // Ordenação por nome que respeita acentos (ver sortKey) e texto das specs para a busca.
  db.function('jl_sortkey', { deterministic: true }, (value) => sortKey(value));
  db.function('jl_specs', { deterministic: true }, (value) => specsText(value));
  return db;
}

/** Apaga eventos com mais de `days` dias. Devolve quantos foram removidos. */
export function pruneOldEvents(db, days = 365) {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  return Number(db.prepare('DELETE FROM events WHERE created_at < ?').run(cutoff).changes);
}

let shared = null;

/** Conexão compartilhada do processo (aberta na primeira chamada). */
export function getDb() {
  if (!shared) shared = openDatabase();
  return shared;
}

export function closeDb() {
  if (shared) {
    shared.close();
    shared = null;
  }
}
