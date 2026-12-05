// npm run setup: cria .env (com senha de admin aleatória) se não existir, cria o banco e o admin inicial.
import fs from 'node:fs';
import path from 'node:path';
import { ensureAdminFromEnv, generatePassword } from '../auth.js';
import { ROOT_DIR, getDbPath, getUploadsDir } from '../config.js';
import { closeDb, getDb } from '../db.js';
import { ensureUploadDirs } from '../images.js';

const envPath = path.join(ROOT_DIR, '.env');
const examplePath = path.join(ROOT_DIR, '.env.example');

function setVar(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, '\n')}${line}\n`;
}

if (fs.existsSync(envPath)) {
  console.log('.env já existe; mantido sem alterações.');
} else {
  let text = fs.existsSync(examplePath) ? fs.readFileSync(examplePath, 'utf8') : '';
  text = setVar(text, 'ADMIN_USERNAME', 'admin');
  text = setVar(text, 'ADMIN_PASSWORD', generatePassword());
  fs.writeFileSync(envPath, text, { mode: 0o600, flag: 'wx' });
  console.log('.env criado.');
}

process.loadEnvFile(envPath);

ensureUploadDirs();
const keep = path.join(getUploadsDir(), '.gitkeep');
if (!fs.existsSync(keep)) fs.writeFileSync(keep, '');

const db = getDb();
if (await ensureAdminFromEnv(db)) console.log(`Admin "${process.env.ADMIN_USERNAME}" criado.`);
else console.log('Já existe admin no banco (ou faltam ADMIN_USERNAME/ADMIN_PASSWORD); nenhum admin criado.');
closeDb();
console.log(`Banco pronto em ${path.relative(ROOT_DIR, getDbPath()) || getDbPath()}.`);
if (process.env.ADMIN_PASSWORD) {
  console.warn(
    '\nAVISO: a senha do admin está em ADMIN_PASSWORD no arquivo .env.\n' +
    'Depois do primeiro acesso, troque-a com `npm run create-admin -- admin` ' +
    'e remova a linha ADMIN_PASSWORD do .env.',
  );
}
