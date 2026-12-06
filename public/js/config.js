/*
 * Configuração da landing page da JampaLeds (LED automotivo).
 *
 * Este é o único arquivo que precisa ser editado para mudar contatos, textos
 * de mensagens do WhatsApp, perguntas frequentes e galeria. As avaliações de
 * clientes não ficam aqui: vêm do servidor (GET /api/reviews).
 *
 * Regra geral: campos com valor null NÃO aparecem no site. Assim que um dado
 * real for confirmado pela loja, basta trocar o null pelo valor.
 */
window.JAMPA_CONFIG = {
  /* Nome da loja, usado em textos gerados pelo site. */
  name: "JampaLeds",

  /* Cidade e estado de atendimento. */
  city: "João Pessoa",
  state: "PB",

  /* Número do WhatsApp no formato internacional, só dígitos:
     55 (Brasil) + 83 (DDD) + número. Usado em todos os links wa.me. */
  whatsapp: "5583987030318",

  /* Número como deve aparecer escrito na página. */
  whatsappDisplay: "(83) 98703-0318",

  /* Link do catálogo da loja dentro do WhatsApp Business. */
  catalogUrl: "https://wa.me/c/5583987030318",

  /* Endereço público do site depois de publicado, ex.: "https://jampaleds.com.br".
     Enquanto for null, a imagem de compartilhamento (og:image) usa caminho relativo.
     Ao publicar, atualize também as metatags og:image/twitter:image no index.html. */
  siteUrl: null,

  /* Endereço da loja física, ex.: "Rua Exemplo, 123 — Bairro, João Pessoa - PB".
     null = a linha de endereço não aparece na seção de contato. */
  address: null,

  /* URL de incorporação do Google Maps (Compartilhar > Incorporar um mapa > copiar
     apenas o valor de src do iframe). null = o mapa não aparece. */
  mapsEmbedUrl: null,

  /* Horário de atendimento. Pode ser um texto ("Seg a Sex, 8h às 18h") ou uma
     lista de textos (["Seg a Sex, 8h às 18h", "Sáb, 8h às 12h"]). null = oculto. */
  hours: null,

  /* Usuário do Instagram, com ou sem @, ex.: "jampaleds". null = oculto. */
  instagram: null,

  /* E-mail de contato. null = oculto. */
  email: null,

  /* Mensagens pré-preenchidas dos links do WhatsApp, uma por contexto.
     Marcadores entre chaves são substituídos automaticamente:
     {NOME} = nome do produto, {TERMO} = texto buscado, {PERGUNTA} = pergunta do FAQ;
     em "finder" (Encontre o LED do seu veículo): {TIPO}, {MODELO}, {ANO} e {LOCAL}.
     As mensagens que terminam em "Modelo/ano: " deixam o cliente completar com o veículo. */
  messages: {
    hero: "Olá! Vim pelo site da JampaLeds e quero saber sobre LED para o meu veículo. Modelo/ano: ",
    about: "Olá! Conheci a JampaLeds pelo site e gostaria de saber mais sobre os LEDs automotivos. Modelo/ano do veículo: ",
    catalogEmpty: "Olá! Vi no site que o catálogo está sendo atualizado. Quais LEDs vocês têm para o meu veículo? Modelo/ano: ",
    search: "Olá! Procurei por \"{TERMO}\" no site da JampaLeds e não encontrei. Vocês têm algo parecido? Modelo/ano do veículo: ",
    faq: "Olá! Vi no site da JampaLeds a pergunta \"{PERGUNTA}\" e gostaria de confirmar essa informação.",
    review: "Olá! Comprei na JampaLeds e gostaria de deixar minha avaliação. Produto e veículo: ",
    contact: "Olá! Encontrei o contato da JampaLeds pelo site e gostaria de atendimento.",
    finalCta: "Olá! Quero trocar a iluminação do meu veículo e gostaria da ajuda da JampaLeds. Modelo/ano: ",
    floating: "Olá! Vim pelo site da JampaLeds.",
    product: "Olá! Encontrei o produto {NOME} no site da JampaLeds e gostaria de saber mais informações sobre ele.",
    /* Lista de pedido: o pedido é salvo no site e a mensagem leva só o cumprimento e o link.
       {NOME} = nome do cliente, {NUMERO} = número do pedido, {LINK} = endereço da página do carrinho. */
    orderLink: "Olá, sou {NOME} e acabei de montar meu carrinho de compras no site da JampaLeds. Quero fechar a compra destes produtos.\n\nPedido № {NUMERO}\n{LINK}",
    /* Reserva, usada só se o site estiver sem o servidor (aberto como arquivo):
       {ITENS} é uma linha por produto com o link da foto; {TOTAL} é o total estimado. */
    order:"Olá! Vim pelo site da JampaLeds e quero fazer este pedido:\n\n{ITENS}\n{TOTAL}\nModelo/ano do veículo: ",
    finder: "Olá! Quero saber qual LED serve no meu veículo: {TIPO} — {MODELO} {ANO} — {LOCAL}."
  },

  /* Perguntas frequentes.
     question: texto da pergunta.
     answer: texto da resposta. Use null quando a resposta depende de uma política
     da loja ainda não confirmada (entrega, pagamento, garantia...). Nesse caso o site
     mostra "Confirme pelo WhatsApp" com um link que já leva a pergunta na mensagem. */
  faq: [
    {
      question: "Vocês entregam?",
      answer: "Sim, a JampaLeds faz entrega. Consulte o prazo e o valor para o seu endereço pelo WhatsApp."
    },
    {
      question: "Quais as formas de pagamento?",
      answer: null
    },
    {
      question: "Os produtos têm garantia?",
      answer: "Sim. Os produtos têm garantia de 90 dias."
    },
    {
      question: "Fazem instalação?",
      answer: "Sim. A instalação é um serviço pago: consulte o valor para o seu veículo pelo WhatsApp."
    },
    {
      question: "O LED serve no meu carro ou moto?",
      answer: "Informe o modelo e o ano do veículo pelo WhatsApp para confirmar a compatibilidade."
    },
    {
      question: "Como faço um pedido?",
      answer: "Pelo WhatsApp (83) 98703-0318: envie o nome do produto e o modelo do veículo e a JampaLeds confirma a disponibilidade."
    }
  ],

  /* Galeria de imagens ilustrativas (referências, não são fotos dos produtos da loja).
     src: endereço da imagem principal.
     fallback: lista de imagens alternativas, tentadas em ordem se a principal falhar.
       Se todas falharem, o item some; se nenhum sobrar, a seção inteira some.
     alt: descrição da imagem para leitores de tela.
     caption: legenda curta exibida sobre a imagem.
     layout: "tall" (vertical), "wide" (horizontal) ou "sq" (quadrada).
     width/height: dimensões da imagem (evitam saltos de layout ao carregar).
     srcset (opcional): versões em larguras diferentes para fotos locais, ex.:
       "assets/img/galeria/farol-800.jpg 800w, assets/img/galeria/farol-1600.jpg 1600w".
     sizes (opcional): largura exibida; sem ele, o site usa um valor pelo layout. */
  gallery: [
    {
      src: "assets/img/aplicacoes/farol-led-garagem.jpg",
      srcset: "assets/img/aplicacoes/farol-led-garagem-800.jpg 800w, assets/img/aplicacoes/farol-led-garagem.jpg 1600w",
      fallback: [],
      alt: "Farol dianteiro de carro com LED aceso em ambiente escuro",
      caption: "Farol em LED",
      layout: "wide",
      width: 1600,
      height: 1075
    },
    {
      src: "assets/img/aplicacoes/farol-drl-noite.jpg",
      srcset: "assets/img/aplicacoes/farol-drl-noite-800.jpg 800w, assets/img/aplicacoes/farol-drl-noite.jpg 1600w",
      fallback: [],
      alt: "Farol de carro com a luz diurna de LED acesa à noite",
      caption: "Farol com DRL aceso",
      layout: "sq",
      width: 1600,
      height: 1063
    },
    {
      src: "assets/img/aplicacoes/moto-farol-led-noite.jpg",
      srcset: "assets/img/aplicacoes/moto-farol-led-noite-800.jpg 800w, assets/img/aplicacoes/moto-farol-led-noite.jpg 1600w",
      fallback: [],
      alt: "Moto com o farol de LED aceso em estrada de serra à noite",
      caption: "Moto com farol LED",
      layout: "sq",
      width: 1600,
      height: 1067
    },
    {
      src: "assets/img/aplicacoes/lanterna-traseira-led.jpg",
      srcset: "assets/img/aplicacoes/lanterna-traseira-led-800.jpg 800w, assets/img/aplicacoes/lanterna-traseira-led.jpg 1600w",
      fallback: [],
      alt: "Lanternas traseiras de LED acesas na traseira de um carro",
      caption: "Lanterna traseira em LED",
      layout: "wide",
      width: 1600,
      height: 901
    },
    {
      src: "assets/img/aplicacoes/iluminacao-ambiente-interna.jpg",
      srcset: "assets/img/aplicacoes/iluminacao-ambiente-interna-800.jpg 800w, assets/img/aplicacoes/iluminacao-ambiente-interna.jpg 1600w",
      fallback: [],
      alt: "Painel e interior de carro com iluminação ambiente em LED",
      caption: "Iluminação ambiente interna",
      layout: "sq",
      width: 1600,
      height: 1069
    },
    {
      src: "assets/img/aplicacoes/farol-angel-eyes-macro.jpg",
      srcset: "assets/img/aplicacoes/farol-angel-eyes-macro-800.jpg 800w, assets/img/aplicacoes/farol-angel-eyes-macro.jpg 1600w",
      fallback: [],
      alt: "Close de farol com anéis angel eyes de LED acesos",
      caption: "Angel eyes em LED",
      layout: "sq",
      width: 1600,
      height: 1067
    },
    {
      src: "assets/img/aplicacoes/farol-neblina-estrada.jpg",
      srcset: "assets/img/aplicacoes/farol-neblina-estrada-800.jpg 800w, assets/img/aplicacoes/farol-neblina-estrada.jpg 1600w",
      fallback: [],
      alt: "Carro com os faróis acesos em estrada com neblina",
      caption: "Faróis na neblina",
      layout: "wide",
      width: 1600,
      height: 1067
    }
  ]
};
