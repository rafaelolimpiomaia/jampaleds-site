# Guia do painel da JampaLeds

Guia rápido para quem cuida do catálogo. O painel fica em `/admin` (por exemplo, `https://seusite.com.br/admin`).

## Entrar e sair

1. Abra `/admin`, digite usuário e senha e clique em **Entrar**.
2. Use **Sair** quando terminar. Por segurança, a sessão expira em 12 horas e o painel pede o login de novo.
3. Após 5 tentativas erradas, o acesso fica bloqueado por até 15 minutos.
4. Esqueceu a senha? Quem administra o servidor gera uma nova com `npm run create-admin -- <usuário>`.

## Por onde começar

O catálogo do WhatsApp (32 produtos com foto e preço) já foi importado. Você pode editar, ativar, desativar e destacar produtos, ou cadastrar novos. Para um produto novo, faça nesta ordem: **1. categoria (se precisar), 2. produto, 3. foto.**

## Categorias

Menu **Categorias**. Categoria é o tipo de produto. As 6 categorias atuais foram criadas pela equipe, porque o catálogo do WhatsApp não tem categorias. Você pode renomeá-las.

- **Adicionar:** digite o nome e a ordem no topo da página e clique em **Adicionar categoria**.
- **Renomear:** clique em Renomear, digite e aperte Enter (Esc cancela).
- **Excluir:** só é possível se a categoria estiver sem produtos. Se tiver, mova ou exclua os produtos antes.
- No site, o filtro de categorias só mostra as que têm produto ativo.

## Produtos

Menu **Produtos**, botão **Novo produto** (atalho: tecla `N`). Preencha:

- **Nome** (obrigatório, 2 a 120 caracteres): aparece no site e na mensagem de WhatsApp. Use o nome do catálogo da loja.
- **Categoria:** escolha na lista ou use **+ Nova** para criar na hora.
- **Descrição:** até 2000 caracteres.
- **Preço (R$):** opcional. Aceita `235`, `235,00` ou `1.234,50`. Vazio = o site não mostra preço. Use o valor do catálogo da loja.
- **Especificações:** uma por linha, até 20 (por exemplo, "12V", "6000K"). Use as setas para reordenar.
- **Ativo, Destaque e Ordem:** veja abaixo.

Clique em **Criar produto** (ou **Salvar alterações**; atalho `Ctrl+Enter`). Para achar um produto, use a busca (atalho: `/`) e os filtros de categoria e situação.

Escreva só informações confirmadas. Se não souber algo, deixe em branco.

## Fotos

- Formatos: JPEG, PNG ou WebP.
- Tamanho: até 4 MB. O painel reduz a foto (máximo de 1600 px) e converte para WebP antes de enviar, então fotos grandes do celular costumam funcionar. Se aparecer "A foto ficou grande demais", tente outra.
- Use **Substituir** para trocar e **Remover** para tirar a foto. Sem foto, o site mostra as iniciais do produto.
- **Texto alternativo:** descreva a foto em poucas palavras (ajuda quem usa leitor de tela). Se deixar vazio, vale o nome do produto.
- Se o produto for salvo mas a foto falhar, o produto fica salvo: reabra e envie a foto de novo.

## Destaque e ordem

- **Destaque:** o produto aparece primeiro no catálogo e ganha mais evidência (o primeiro aparece grande). Hoje nenhum produto está em destaque: marque "Destaque" no produto que você quer mostrar grande. Dá para ligar e desligar direto na lista.
- **Ordem:** número de 0 a 9999. **Menor aparece primeiro.** Entre produtos iguais em destaque, vale a ordem; se empatar, vale o nome.

## Ativar e desativar

- **Ativo:** aparece no site.
- **Inativo:** some do site, mas continua no painel e pode voltar depois. Use para produto em falta.
- **Excluir** apaga o produto e a foto de vez, sem como desfazer. Na dúvida, desative.

## Painel inicial: indicadores

- **Ativos / Inativos:** produtos visíveis e ocultos no site.
- **Destaque:** produtos marcados como destaque.
- **Sem foto:** produtos sem imagem. Clique para ver a lista e completar.
- **Categorias vazias:** categorias sem produto (não aparecem no site). Clique para ver.
- **Atualizados recentemente:** últimos produtos editados, com atalho para **Editar**.

## Avaliações

Menu **Avaliações** (`#/avaliacoes`). Os clientes avaliam pelo próprio site, no botão "Avaliar produto", e a avaliação é publicada na hora, sem aprovação. Por isso a moderação é feita aqui, excluindo o que não deve ficar.

- **O que aparece:** todas as avaliações, das mais recentes para as mais antigas, com nome, nota, produto, comentário, fotos (até 3) e data.
- **Excluir:** clique em **Excluir** e confirme. A exclusão é permanente: apaga a avaliação e as fotos, sem como desfazer.
- Não há edição: o painel só lista e exclui.
- Não são guardados IP, e-mail nem telefone de quem avalia.
- Se o produto avaliado for excluído depois, a avaliação continua com o nome que ele tinha.

No painel inicial, o card **Avaliações** mostra o total, a nota média e quantas chegaram nos últimos 7 dias.

## Cliques no WhatsApp

Mostra quantas vezes visitantes clicaram em um botão de WhatsApp do site, nos últimos 7 e 30 dias. Não é o número de vendas nem de conversas: é só o clique. Não são guardados nome, telefone nem IP.

- **Por origem:** de onde veio o clique: Topo (hero), Botão do produto, Cabeçalho, Botão flutuante, Sobre, Catálogo, Dúvidas, Contato, Chamada final, Rodapé, Avaliações ou Busca sem resultado. "Busca sem resultado" mostra o que clientes procuraram e não acharam, uma dica do que cadastrar.
- **Produtos mais pedidos:** produtos com mais cliques no botão do próprio produto.
- Os cliques só são contados quando o site está no ar pelo servidor. Aberto direto do arquivo, não contam.
