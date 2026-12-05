// npm run create-admin -- <usuario>: cria o admin ou redefine a senha. A nova senha é impressa uma única vez.
import { USERNAME_RE, generatePassword, upsertAdmin } from '../auth.js';
import { closeDb, getDb } from '../db.js';

const username = process.argv[2];
if (!username || !USERNAME_RE.test(username)) {
  console.error('Uso: npm run create-admin -- <usuario>  (3 a 64 letras, números, ponto, hífen ou sublinhado)');
  process.exit(1);
}

const password = generatePassword();
const { created } = await upsertAdmin(getDb(), username, password);
closeDb();
console.log(created ? `Admin "${username}" criado.` : `Senha do admin "${username}" redefinida (sessões antigas encerradas).`);
console.log(`Senha: ${password}`);
console.log('Guarde esta senha agora: ela não será exibida novamente.');
