# Roteiro E2E manual (painel + site público)

Pré-requisitos: Node 24, navegador. Use banco e uploads temporários para não sujar os dados reais.

## Preparação
1. Escolha uma pasta temporária, por exemplo `$TMP/jl-e2e`.
2. Suba o servidor (não imprima a senha em logs):
   `DB_PATH=$TMP/jl-e2e/db.sqlite UPLOADS_DIR=$TMP/jl-e2e/uploads PORT=3111 ADMIN_USERNAME=admin_e2e ADMIN_PASSWORD=<senha-temporária> node server/server.js`
   (o admin é criado no primeiro start quando o banco não tem admins).
3. Tenha uma imagem PNG/JPEG/WebP pequena para o upload.

## Fluxo
1. Abra `http://localhost:3111/admin`, faça login. Esperado: painel com estatísticas zeradas.
2. Categorias: crie "Faróis". Esperado: aparece na lista, com 0 produtos.
3. Produtos: crie "Farol LED H4" na categoria "Faróis", com descrição, 2 specs e foto. Esperado: miniatura na lista e sem erro no console.
4. Abra `http://localhost:3111/`. Esperado: o produto aparece no catálogo com a foto.
5. Filtro por categoria "Faróis": o produto aparece. Busca por "farol" (e "FAROL", sem acento) mostra o produto; busca por "xyz" mostra estado vazio.
6. O link de WhatsApp do produto é `https://wa.me/5583987030318?text=...` e o texto codificado contém "Farol LED H4".
7. Antes de clicar, intercepte a abertura: `window.open = (u) => { window.__wa = u; }` e, se o link usar `target=_blank`, remova o atributo `target` com `document.querySelector('a[href*="wa.me"]').removeAttribute('target')`. Clique no link do produto e confira `window.__wa` ou o `href`.
8. Volte ao painel e recarregue o dashboard. Esperado: cliques do WhatsApp (7d e 30d) incrementados, com o contexto `product` e o produto em "mais clicados".
9. No painel, desative o produto. Em `/`, recarregue. Esperado: o produto some do catálogo e a categoria some do filtro (nenhum produto ativo).
10. Reative e exclua o produto. Esperado: some do painel e o arquivo sai da pasta de uploads.
11. Faça logout. Esperado: `/api/admin/stats` responde 401.

## Responsivo e console
Repita os passos 1, 4 e 5 em 375 px e em 1440 px de largura. Esperado:
- sem erros nem avisos de CSP no console;
- sem rolagem horizontal;
- botões e links clicáveis, com texto legível.

## Limpeza
Pare o servidor (Ctrl+C) e apague a pasta temporária.
