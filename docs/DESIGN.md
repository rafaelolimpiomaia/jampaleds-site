# JampaLeds — Direção visual e especificação do painel
Escrito pelo Agente 1 (UI/UX) e mantido pelo coordenador.

## A. Sistema visual

**Conceito: temperatura de cor.** Uma estrada à noite, iluminada por faróis.
- O fundo é quase preto.
- `--light` (3000K/4300K/6000K, padrão 6000K) tinge halos, feixes e o botão primário.
- O âmbar `--k3000` é reservado a **foco e interação**.
- As assinaturas visuais são a fita de LED `.led-strip` e o rótulo Kelvin `.k-label`.

### Tokens (public/css/styles.css)

| Token | Valor | Uso |
|---|---|---|
| `--bg` / `--bg-2` / `--bg-3` | #0A0C11 / #11141B / #181C25 | Fundo, seção alternada e superfície elevada |
| `--line` / `--line-strong` | rgba(237,234,227,.12) / .24 | Linhas e bordas |
| `--text` / `--muted` | #EDEAE3 / #A9A59C | Texto e texto secundário |
| `--k3000` / `--k4300` / `--k6000` | #FFB547 / #FFE2B8 / #CFE6FF | Escala Kelvin |
| `--wa` | #25D366 | Apenas no ícone do WhatsApp |

### Tipografia
- **Display:** Bricolage Grotesque 600–800, letter-spacing −0.02 a −0.06em, line-height 0.86–1.1.
- **Texto:** Manrope 400/600/700, 1rem/1.6.
- **Rótulos:** 0.78–0.8rem, peso 600, maiúsculas, tracking 0.1–0.14em, cor muted.
- **Números:** `tabular-nums`.

### Espaçamento e raios
- **Espaçamento:** `--gutter` clamp(20px,5vw,56px); `--section-y` clamp(72px,11vw,150px); container de 1240px; header de 68px.
- **Raios:**

  | Elemento | Raio |
  |---|---|
  | Botões e chips | Pílula (999px) |
  | Mídia | 14px |
  | Inputs | 12px |
  | Miniaturas | 10px |
  | Tags | 6px |

- **Halos:** o halo do botão primário no hover é `0 0 32px -4px var(--light)`.

### Movimento e foco
- **Movimento:**
  - Microinterações de 0.2s ease.
  - Troca de `--light` em 0.9s.
  - Accordion do FAQ em 260/200ms.
  - Com `prefers-reduced-motion`, tudo é desligado.
- **Foco:** `:focus-visible` com outline âmbar de 2px e offset de 3px.

### Correções aplicadas ou pedidas no site público
1. **CSP: nenhum atributo `style=""`.**
   - Nos `<stop>` do SVG, usar `class="stop-light"` (`.stop-light{stop-color:var(--light)}`) e `stop-opacity` como atributo.
   - Criar as classes `.k-3000{--k:#FFB547}`, `.k-3500{--k:#FFC874}`, `.k-4000{--k:#FFD99C}`, `.k-4300{--k:#FFE2B8}`, `.k-5000{--k:#F1E9DC}`, `.k-5500{--k:#DEE8F4}` e `.k-6000{--k:#CFE6FF}`.
2. **Escala de títulos:**

   | Token | Valor | Onde |
   |---|---|---|
   | `--fs-d1` | clamp(2.7rem,10.5vw,6.6rem) | Hero e CTA final |
   | `--fs-d2` | clamp(2.4rem,7vw,4.5rem) | Todos os h2 |
   | `--fs-d3` | clamp(1.8rem,4vw,2.8rem) | Produto em destaque e títulos de estado |

3. **Eyebrows:** remover o "0N —" e manter só a temperatura e o nome da seção. A numeração quebrava quando uma seção ficava oculta.
4. **Avaliações:** a decisão do coordenador é manter a seção visível com o estado inicial, porque o cliente pediu uma seção preparada. O estado vazio precisa ser alinhado à esquerda e seguir o ritmo editorial da página, sem caixa tracejada centralizada.
5. **Alvos de toque:**
   - Chips com no mínimo 44px.
   - Links do footer com `inline-block` e `padding-block` de 10px.
   - `.faq-a__inner` com `padding-right` 0 no mobile e 48px a partir de 768px.
6. **Contexto do WhatsApp:** usar o atributo `data-wa-context`, separado da chave da mensagem (`data-wa`):

   | Elemento | Contexto |
   |---|---|
   | header | `header` |
   | CTA final | `final` |
   | footer | `footer` |
   | Passo 2 | `contact` |

## B. Painel administrativo (/admin)

### Base
- Herda `--bg`, `--line`, `--text`, `--muted` e as fontes do site.
- O texto do painel é Manrope 15px.
- Bricolage aparece só no h1 de cada página (1.5rem/700) e nos números dos indicadores (2rem, tabular).
- **Acento:** só `--k3000`, em:
  - botão primário (fundo âmbar com texto `--bg`);
  - item de menu ativo;
  - foco;
  - marcação de "Destaque".
- **Tokens novos:**

  | Token | Valor |
  |---|---|
  | `--danger` | #FF6B5E |
  | `--ok` | `var(--k6000)` |
  | Espaçamento | 4/8/12/16/24/32 |
  | `--radius-sm` / `--radius` | 8px / 12px |

- **Status:**
  - **Ativo:** ponto aceso em `--k6000` com halo, acompanhado do texto.
  - **Inativo:** ponto vazado em muted, acompanhado do texto.
- **Movimento:** sem loops. Transições de 0.15–0.2s.
- **CSP:**
  - Nada inline.
  - As barras usam `el.style.setProperty('--v', n)`.
  - A pré-visualização de imagem só pode usar URLs `data:`, nunca `blob:`.

### 1. Login
- Cartão de até 400px com `.kelvin-bar` no topo.
- Campos Usuário (`autocomplete=username`) e Senha (`autocomplete=current-password`), com botão "Mostrar senha" usando `aria-pressed`.
- **Erros e estados:**
  - **401:** "Usuário ou senha incorretos." em `role=alert`, com o foco voltando para a senha.
  - **429:** mostra a `error.message` da API, ou "Muitas tentativas. Aguarde até 15 minutos e tente de novo." O botão fica desabilitado por 60s.
  - **Enviando:** "Entrando…" com `aria-busy`.
- **Nota fixa:** "Para redefinir a senha, quem administra o servidor executa `npm run create-admin -- <usuário>`; a nova senha aparece uma única vez no terminal."

### 2. Shell
- **Desktop (≥960px):** sidebar de 232px.
  - Itens: Painel, Produtos e Categorias.
  - Rodapé da sidebar: "Ver site ↗" e "Sair".
  - Item ativo com `aria-current=page` e barra âmbar de 3px.
- **Mobile:** topbar de 56px (logo + Sair) e barra inferior fixa com 4 abas (Painel, Produtos, Categorias, Site), com 56px e safe-area.
- **Rotas:** por hash (`#/painel`, `#/produtos`, `#/categorias`). Na troca de rota, o foco vai para o h1.
- **Saída e sessão:**
  - Ao sair, mostra "Você saiu do painel.".
  - Qualquer resposta 401 leva ao login com "Sua sessão expirou. Entre de novo."

### 3. Painel (dashboard)
- **Indicadores:** ativos, inativos, destaque, sem foto e categorias vazias. "Sem foto" e "categorias vazias" levam à lista já filtrada.
- **Cliques no WhatsApp:**
  - Total de 7 e 30 dias.
  - "Por origem": barras horizontais em CSS, com o número sempre visível.
  - "Produtos mais pedidos".
- **Atualizados recentemente:** lista com link "Editar".
- **Rótulos de contexto:**

  | Contexto | Rótulo |
  |---|---|
  | hero | Topo (hero) |
  | product | Botão do produto |
  | header | Cabeçalho |
  | floating | Botão flutuante |
  | about | Sobre |
  | catalog | Catálogo |
  | faq | Dúvidas |
  | contact | Contato |
  | final | Chamada final |
  | footer | Rodapé |
  | reviews | Avaliações |
  | search | Busca sem resultado |
  | null | Sem origem |

- **Estados vazios:**
  - **Sem categorias:** guia "Comece por aqui: 1. Cadastre a primeira categoria → 2. Cadastre o primeiro produto → 3. Adicione a foto", com o passo atual em âmbar e um botão em cada passo.
  - **Sem cliques:** "Nenhum clique no WhatsApp nos últimos 30 dias. Os cliques são contados quando o site está no ar pelo servidor."
- **Carregamento e erro:** skeleton estático enquanto carrega. Em caso de erro, "Não foi possível carregar os números." com o botão [Tentar de novo].

### 4. Produtos
- **Desktop:** tabela com:
  - miniatura de 48px (iniciais quando não há foto);
  - Nome;
  - Categoria ("Sem categoria" se vazia);
  - Status (ponto + texto);
  - Destaque como toggle com `aria-pressed`, que faz PUT;
  - ações Editar e Ativar/Desativar.
- **Mobile:** cartões compactos com altura mínima de 64px.
- **Busca e filtros:**
  - Busca com debounce de 250ms e atalho `/`.
  - Filtro de categoria em select e de status em rádios (Todos, Ativos, Inativos).
  - Contagem em `aria-live`.
- **Drawer:** `<dialog>` com `showModal`, de 520px no desktop e tela cheia no mobile.
  - **Nome:** 2–120 caracteres.
  - **Categoria:** select, mais o botão "+ Nova" que abre um mini-form inline, cria a categoria e já a seleciona.
  - **Descrição:** até 2000 caracteres, com contador.
  - **Especificações:** até 20 linhas de 160 caracteres. Botões ↑ ↓ e Remover com `aria-label`, e o foco vai para a linha nova.
  - **Ativo:** ligado por padrão.
  - **Destaque.**
  - **Ordem:** 0–9999, com a dica "menor aparece primeiro".
- **Imagem:**
  - Dropzone: um label envolvendo `input type=file accept=image/jpeg,image/png,image/webp`.
  - No navegador, a imagem é redimensionada para no máximo 1600px e convertida para WebP com qualidade 0.85, com pré-visualização em `data:`.
  - Alt de até 200 caracteres ("Se vazio, usa o nome do produto").
  - Botões Substituir e Remover (com confirmação).
- **Produto novo:**
  - Primeiro faz POST do produto e depois POST da imagem.
  - Se a imagem falhar, mostra o toast "Produto salvo, mas a foto não foi enviada: {msg}" e coloca o drawer em modo edição.
- **Validação:**
  - Cada `error.fields[k]` aparece abaixo do campo, com `aria-invalid` e `aria-describedby`.
  - Campos desconhecidos vão para um resumo `role=alert`.
  - O foco vai para o primeiro campo inválido.
- **Excluir:** `<dialog>` com o texto "Excluir 'Nome'? A foto também será apagada. Essa ação não pode ser desfeita."
  - Botão [Cancelar] com foco inicial.
  - Botão [Excluir produto] na cor `--danger`.
- **Toasts:** `aria-live` (erros com `role=alert`), duração de 5s, com pausa no hover.
- **Atalhos de teclado:** `/` foca a busca, `N` abre um produto novo e `Ctrl+Enter` salva.

### 5. Categorias
- **Tabela:** Nome, Produtos ("{n} ({ativos} ativos)"), Ordem e ações (Renomear, Excluir). O formulário de criação fica no topo.
- **Renomear inline:** Enter salva e Esc cancela.
- **Excluir:** pede confirmação em `<dialog>` e mostra a mensagem do erro 409 quando a categoria tem produtos.
- **Estado vazio:** "Nenhuma categoria ainda. Crie a primeira, por exemplo o tipo de produto que a loja vende."

### 6. Acessibilidade
- Labels sempre visíveis.
- Campos obrigatórios marcados com "*" e um texto `sr-only` "(obrigatório)".
- Foco âmbar nunca removido.
- Alvos de toque de 44px no mobile e 36px no desktop.
- Status nunca indicado só por cor.
- Tabelas com `th[scope]` e caption `sr-only`.
- `aria-busy` durante o carregamento.

### 7. Textos da interface

| Situação | Texto |
|---|---|
| Ações principais | Entrar · Sair · Novo produto · Salvar alterações · Criar produto · Cancelar · Excluir produto · Adicionar categoria · Tentar de novo |
| Confirmações de sucesso | Produto criado. · Alterações salvas. · Produto excluído. · Foto atualizada. · Categoria renomeada. |
| Lista vazia | "Nenhum produto cadastrado ainda." [Cadastrar o primeiro produto] |
| Busca sem resultado | Nenhum produto encontrado para "{termo}". [Limpar filtros] |
| Erro 413 | A foto ficou grande demais. Tente outra imagem. |
| Erro 415 | Formato não aceito. Use JPEG, PNG ou WebP. |
| Erro 500 | Algo deu errado no servidor. Tente de novo em instantes. |
| Erro de rede | Sem conexão com o servidor. |

### Responsivo

| Largura | Layout |
|---|---|
| Até 959px | Topbar + barra inferior, cartões, drawer em tela cheia, indicadores em 2 colunas |
| A partir de 960px | Sidebar, tabela, drawer de 520px, indicadores em 5 colunas |
| A partir de 1280px | Conteúdo com até 1200px |
