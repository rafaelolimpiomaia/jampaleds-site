# JampaLeds

Site e painel administrativo da JampaLeds, loja de LED automotivo em João Pessoa-PB. O site público mostra o catálogo e leva o cliente ao WhatsApp. O painel (`/admin`) permite cadastrar categorias e produtos, enviar fotos e acompanhar os cliques no WhatsApp.

## Requisitos

- Node.js 24 ou superior.
- Nenhuma dependência npm em produção. O `npm install` só instala o jsdom, usado nos testes.

## Início rápido

```
npm run setup
npm start
```

Depois abra:

- Site: http://localhost:3000
- Painel: http://localhost:3000/admin

`npm run setup` cria o arquivo `.env`, o banco SQLite (`data/jampaleds.db`) e o admin inicial. As credenciais iniciais ficam no `.env`: usuário em `ADMIN_USERNAME` (padrão `admin`) e senha aleatória em `ADMIN_PASSWORD`.

**Troque a senha depois do primeiro acesso:**

```
npm run create-admin -- admin
```

A nova senha aparece uma única vez no terminal. Em seguida, apague a linha `ADMIN_PASSWORD` do `.env`. O mesmo comando redefine a senha se ela for esquecida.

## Estrutura de pastas

```
server/            Servidor Node (API, autenticação, banco, imagens)
  scripts/         setup.js e create-admin.js
public/            Arquivos servidos ao navegador
  index.html, css/, js/, assets/   Site público
  admin/                           Painel
  uploads/products/                Fotos enviadas (gravadas pelo servidor)
  uploads/reviews/                 Fotos das avaliações dos clientes
catalog/           Catálogo do WhatsApp (JSON e fotos) para importação
data/              Banco SQLite (criado automaticamente)
tests/             Testes
docs/              ARQUITETURA.md, DESIGN.md, ADMIN.md
.env.example       Modelo de configuração
```

## Catálogo de produtos

O catálogo real do WhatsApp Business da loja (https://wa.me/c/5583987030318) foi importado em 05/12/2026: 32 produtos com foto e preço. Nada foi inventado. Os dados estão em `catalog/whatsapp-catalogo.json` e as fotos em `catalog/fotos/jampaleds-NN.jpg`.

Num banco novo, importe com:

```
npm run import-catalog
```

- Só funciona com a tabela de produtos vazia.
- `npm run import-catalog -- --update` atualiza os produtos já importados (casando pelo número do item) e só troca a foto se o arquivo mudou.
- Opções: `--catalog <arquivo.json>` e `--fotos <pasta>` (padrão: a pasta `fotos` ao lado do JSON).
- A importação é tudo ou nada: se algum item for inválido, nada é gravado.

As 6 categorias foram criadas pela equipe, porque o catálogo do WhatsApp não tem categorias. Podem ser renomeadas no painel.

Cada produto tem preço opcional (`priceCents`, em centavos). No painel, o campo "Preço (R$)" aceita `235`, `235,00` e `1.234,50`, e o site mostra o preço quando ele existe.

Nenhum produto está em destaque. Para escolher o que aparece grande no catálogo, marque "Destaque" no painel.

Novos produtos, fotos e preços também se cadastram pelo painel: [docs/ADMIN.md](docs/ADMIN.md). Sem produtos ativos, o site mostra "Catálogo sendo atualizado".

## Dados da loja: public/js/config.js

É o arquivo a editar para contatos, mensagens e FAQ. Campos `null` não aparecem no site. Troque o `null` só por dados confirmados pela empresa:

- `address`: endereço da loja.
- `mapsEmbedUrl`: valor do `src` do iframe em Google Maps > Compartilhar > Incorporar um mapa.
- `hours`: horário (texto ou lista de textos).
- `instagram`: usuário, com ou sem `@`.
- `email`: e-mail de contato.
- `faq`: entrega, garantia (90 dias) e instalação (serviço pago) já têm resposta confirmada pela loja. Formas de pagamento ainda estão `null` e aparecem como "Confirme pelo WhatsApp"; preencha `answer` quando a loja confirmar.
- `messages.orderLink`: mensagem do carrinho. O cliente monta a lista no catálogo, informa o nome e toca em "Enviar pedido no WhatsApp". O site salva o carrinho e abre o WhatsApp da loja com o cumprimento, o número do pedido no mês e o link do carrinho (`/carrinho/<número>-<código>`), uma página com os produtos no mesmo visual do catálogo, a quantidade, o valor unitário e o total. `{NOME}`, `{NUMERO}` e `{LINK}` são trocados automaticamente. `messages.order` é a reserva usada só sem servidor (lista em texto, com o link de cada foto).
- `reviews`: não existe mais em `config.js`. As avaliações vêm do formulário "Avaliar produto" do site (nome, produto, 1 a 5 estrelas, comentário e até 3 fotos) e são publicadas na hora. A moderação é feita no painel, excluindo a avaliação em "Avaliações" (veja [docs/ADMIN.md](docs/ADMIN.md)). Não publique avaliações inventadas.
- `siteUrl`: endereço público do site (veja "Publicação").

### WhatsApp e mensagens

- `whatsapp`: número em formato internacional, só dígitos (hoje `5583987030318`). Vale para todos os links `wa.me`.
- `whatsappDisplay`: como o número aparece escrito. Atualmente `(83) 98703-0318`. O FAQ "Como faço um pedido?" também traz o número escrito no texto, então atualize os dois se o número mudar.
- `catalogUrl`: link do catálogo no WhatsApp Business.
- `messages`: texto pré-preenchido de cada botão. `{NOME}`, `{TERMO}` e `{PERGUNTA}` são trocados automaticamente.

## Testes

```
npm install
npm test
```

Roda os testes da API (incluindo as avaliações) e o smoke do site (jsdom, instalado como devDependency). O resultado esperado é 148 de 148 aprovados, sem nenhum pulado.

## Publicação em produção

- Defina `NODE_ENV=production`. O cookie de sessão passa a ter o atributo `Secure`; por isso o painel precisa ser acessado por HTTPS. (`COOKIE_SECURE=1` faz o mesmo fora de produção.)
- O servidor fala HTTP. Coloque um proxy reverso (nginx, Caddy etc.) na frente para fornecer HTTPS.
- Com proxy, defina `TRUST_PROXY=N`, com N igual ao número de proxies confiáveis. Assim os limites de tentativas de login e de eventos usam o IP real do cliente. Mantenha `0` se não houver proxy.
- **Atrás de proxy, `TRUST_PROXY` é obrigatório para as avaliações.** Sem ele, todos os visitantes parecem ter o IP do proxy e o limite de 3 avaliações a cada 10 minutos (e 10 por dia) por IP passa a valer para o site inteiro.
- Faça backup de `data/` (banco) e `public/uploads/` (fotos, incluindo `public/uploads/reviews`, as fotos das avaliações, que devem ir junto com o banco). A pasta `catalog/` é a origem da importação: guarde-a também. Se usar `DB_PATH` ou `UPLOADS_DIR`, copie esses locais.
- Defina `siteUrl` em `public/js/config.js` e use URL absoluta (com `https://`) nas metatags `og:image` e `twitter:image` do `public/index.html`, hoje relativas (`assets/og-image.png`). Adicione também `<link rel="canonical">` com o endereço público; o `index.html` ainda não tem.
- Defina `PUBLIC_URL` no `.env` com o endereço público (ex.: `https://jampaleds.com.br`). É o endereço que vai no link do carrinho e na prévia do WhatsApp.
- Remova `ADMIN_PASSWORD` do `.env`.

## Segurança (resumo)

- Senhas guardadas com scrypt; sessão em cookie `HttpOnly` e `SameSite=Strict`, válida por 12 h.
- Proteção CSRF em todas as ações do painel.
- Login limitado a 5 falhas por 15 minutos (por IP e usuário).
- Fotos validadas pelo conteúdo real do arquivo (JPEG, PNG ou WebP, até 4 MB).
- CSP restritiva: sem scripts nem estilos inline.
- Os cliques no WhatsApp são contados sem guardar IP nem dado pessoal.
- Carrinhos guardam só o nome do cliente e os produtos. A página do carrinho não é indexada e o link tem um código aleatório.
- Nunca versione o `.env` nem os dados de `data/`.

## Pendências conhecidas

- As imagens da galeria (`gallery` em `config.js`) são ilustrativas, do Unsplash e hospedadas fora do projeto. Não são fotos dos produtos da loja. Substituir por fotos reais quando houver.
- Confirmar com a loja endereço, mapa, horário, Instagram, e-mail e as respostas do FAQ.

Mais detalhes técnicos em [docs/ARQUITETURA.md](docs/ARQUITETURA.md) e [docs/DESIGN.md](docs/DESIGN.md).
