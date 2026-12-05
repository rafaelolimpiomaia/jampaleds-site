/*
 * Produtos (LED automotivo) exibidos na seção "Catálogo".
 *
 * A lista começa vazia: os produtos reais serão inseridos a partir do catálogo
 * do WhatsApp da loja. Enquanto estiver vazia, o site mostra o aviso
 * "Catálogo sendo atualizado" com links para o catálogo e para a conversa.
 *
 * Formato de cada produto:
 * {
 *   id: "lampada-farol-01",           // identificador único, sem espaços (obrigatório)
 *   name: "Nome do produto",           // nome exibido e enviado na mensagem do WhatsApp (obrigatório)
 *   category: "Faróis",               // categoria; vira um filtro quando houver 2 ou mais (obrigatório)
 *   description: "Texto curto" | null, // descrição; null = não aparece
 *   specs: ["12V", "6000K"] | null,    // especificações em lista; null ou [] = não aparece
 *   image: "assets/produtos/arquivo.jpg" | null, // foto; null = placeholder com as iniciais
 *   imageAlt: "Descrição da foto",     // texto alternativo da foto (para leitores de tela)
 *   priceCents: 23500 | null,          // preço em centavos (23500 = R$ 235,00); null = não aparece.
 *                                      // Use só preços do catálogo oficial do WhatsApp.
 *   featured: true | false             // opcional; destaques aparecem primeiro
 * }
 *
 * O primeiro produto da lista (ou do filtro ativo) aparece em destaque.
 */
window.JAMPA_PRODUCTS = [];
