// npm run import-catalog [-- --update] [--catalog <arquivo.json>] [--fotos <pasta>]
// Importa o catálogo oficial do WhatsApp (catalog/whatsapp-catalogo.json) usando as mesmas
// validações e funções de escrita da API. Sem --update, só roda com a tabela de produtos vazia;
// com --update, faz upsert casando pelo número do item (n), guardado em products.source_ref.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  getProductRow, insertCategory, insertProduct, replaceProductImage, updateCategory, updateProduct,
  validateCategory, validateProduct,
} from '../catalog.js';
import { ROOT_DIR, getUploadsDir } from '../config.js';
import { closeDb, getDb } from '../db.js';
import { HttpError } from '../http-utils.js';
import { deleteImageFile, ensureUploadDirs, resolveImagePath, validateImageBuffer } from '../images.js';

const { values: args } = parseArgs({
  options: {
    update: { type: 'boolean', default: false },
    catalog: { type: 'string', default: path.join(ROOT_DIR, 'catalog', 'whatsapp-catalogo.json') },
    fotos: { type: 'string' },
  },
});
const catalogPath = path.resolve(args.catalog);
const photosDir = path.resolve(args.fotos ?? path.join(path.dirname(catalogPath), 'fotos'));
const uploadsDir = getUploadsDir();

function fail(message) {
  console.error(`Erro: ${message}`);
  process.exitCode = 1;
}

/** Texto legível de um erro de validação da API. */
function describeError(err) {
  if (err instanceof HttpError && err.fields) {
    return `${err.message} ${Object.entries(err.fields).map(([k, v]) => `${k}: ${v}`).join('; ')}`;
  }
  return err.message;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function readCatalog() {
  const data = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  if (!Array.isArray(data.categories) || !Array.isArray(data.products)) {
    throw new Error('o arquivo precisa ter as listas "categories" e "products".');
  }
  const seen = new Set();
  for (const item of data.products) {
    if (!Number.isInteger(item?.n) || item.n < 1) throw new Error(`item com "n" inválido: ${JSON.stringify(item?.n)}.`);
    if (seen.has(item.n)) throw new Error(`o número ${item.n} aparece mais de uma vez.`);
    seen.add(item.n);
  }
  return data;
}

/** Lê e valida a foto do item (magic bytes e tamanho, como no upload). null se não existir. */
function readPhoto(n) {
  const file = path.join(photosDir, `jampaleds-${String(n).padStart(2, '0')}.jpg`);
  if (!fs.existsSync(file)) return null;
  try {
    return { file, ...validateImageBuffer(fs.readFileSync(file)) };
  } catch (err) {
    throw new Error(`foto ${path.basename(file)} inválida: ${describeError(err)}`);
  }
}

/** Arquivo atual do produto é idêntico à foto? (compara sha256). */
function samePhoto(row, buf) {
  const current = resolveImagePath(uploadsDir, row.image_path);
  if (!current || !fs.existsSync(current)) return false;
  return sha256(fs.readFileSync(current)) === sha256(buf);
}

function upsertCategories(db, names) {
  const ids = new Map();
  names.forEach((name, index) => {
    const existing = db.prepare('SELECT id FROM categories WHERE lower(name) = lower(?)').get(String(name).trim());
    if (existing) {
      updateCategory(db, existing.id, validateCategory({ sortOrder: index + 1 }, { partial: true }));
      ids.set(name, existing.id);
    } else {
      ids.set(name, insertCategory(db, validateCategory({ name, sortOrder: index + 1 })));
    }
  });
  return ids;
}

function run() {
  if (!fs.existsSync(catalogPath)) return fail(`catálogo não encontrado em ${catalogPath}.`);
  let catalog;
  try {
    catalog = readCatalog();
  } catch (err) {
    return fail(`catálogo inválido: ${err.message}`);
  }

  const db = getDb();
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM products').get();
  if (count > 0 && !args.update) {
    return fail(
      `a tabela de produtos já tem ${count} registro(s); nada foi importado. ` +
      'Para atualizar os produtos vindos do catálogo, rode `npm run import-catalog -- --update`.',
    );
  }
  if (!fs.existsSync(photosDir)) console.warn(`Aviso: pasta de fotos ${photosDir} não existe; os produtos serão importados sem foto.`);
  ensureUploadDirs(uploadsDir);

  const summary = { created: 0, updated: 0, photosSet: 0, photosKept: 0, withoutPhoto: 0 };
  const newFiles = [];
  const oldFiles = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    const categoryIds = upsertCategories(db, catalog.categories);
    for (const item of catalog.products) {
      const label = `item ${item.n} (${item.name})`;
      if (!categoryIds.has(item.category)) throw new Error(`${label}: categoria "${item.category}" não está em "categories".`);
      const fields = {
        name: item.name,
        description: item.description,
        priceCents: item.priceCents,
        categoryId: categoryIds.get(item.category),
      };
      const photo = readPhoto(item.n);
      const existing = args.update
        ? db.prepare('SELECT id FROM products WHERE source_ref = ?').get(String(item.n))
        : null;

      let id;
      try {
        if (existing) {
          id = existing.id;
          const data = validateProduct(db, fields, { partial: true });
          if (getProductRow(db, id).image_path) data.imageAlt = data.name;
          updateProduct(db, id, data);
          summary.updated++;
        } else {
          const data = validateProduct(db, { ...fields, featured: false, active: true, sortOrder: item.n });
          id = insertProduct(db, data, { sourceRef: String(item.n) });
          summary.created++;
        }
      } catch (err) {
        throw new Error(`${label}: ${describeError(err)}`);
      }

      const row = getProductRow(db, id);
      if (photo) {
        if (samePhoto(row, photo.buf)) {
          summary.photosKept++;
        } else {
          const { relPath, oldPath } = replaceProductImage(db, uploadsDir, row, photo.buf, photo.ext, row.name);
          newFiles.push(relPath);
          if (oldPath) oldFiles.push(oldPath);
          summary.photosSet++;
        }
      } else {
        if (!row.image_path) summary.withoutPhoto++;
        console.warn(`Aviso: ${label} sem foto (jampaleds-${String(item.n).padStart(2, '0')}.jpg não encontrada)${row.image_path ? '; mantida a foto atual' : ''}.`);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    for (const rel of newFiles) deleteImageFile(uploadsDir, rel);
    return fail(`${err.message} Nada foi gravado.`);
  }
  // Só depois do COMMIT as fotos substituídas podem sair do disco.
  for (const rel of oldFiles) deleteImageFile(uploadsDir, rel);

  console.log(
    `Importação concluída: ${summary.created} criado(s), ${summary.updated} atualizado(s), ` +
    `${summary.photosSet} foto(s) gravada(s), ${summary.photosKept} foto(s) sem mudança, ` +
    `${summary.withoutPhoto} produto(s) sem foto.`,
  );
}

try {
  run();
} finally {
  closeDb();
}
