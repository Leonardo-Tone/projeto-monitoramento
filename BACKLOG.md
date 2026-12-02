# Backlog — Vigia

## P1 · Blindar persistência local do `registry.json` contra corrupção (bytes zerados)

- **Status:** Implementado.
- **Registrado em:** 2026-11-28
- **Arquivo afetado:** `interface/server/storage.mjs` (`loadRegistry` e `registryWriter`)
- **Problema observado:**
  Em encerramentos abruptos do Windows/processo durante a escrita (`writeFile` + `rename` sem `fsync`), o arquivo `registry.json` em `%APPDATA%\Vigia\data\` pode ficar preenchido com bytes nulos (`0x00`). Na inicialização seguinte, `JSON.parse` lança `SyntaxError`, impedindo o Vigia de abrir (inclusive após reinstalar outra versão).
- **Correção planejada:**
  1. Em `registryWriter`: gravar o arquivo temporário com `fileHandle.sync()` (`fsync`) antes do `rename` para `registry.json`.
  2. Manter uma cópia íntegra anterior em `registry.bak.json` a cada gravação válida.
  3. Em `loadRegistry`: se `registry.json` falhar no `JSON.parse` ou na validação de schema:
     - Mover o arquivo corrompido para quarentena (`registry.json.corrupted-<timestamp>`).
     - Tentar restaurar automaticamente de `registry.bak.json`.
     - Se também não houver backup válido, iniciar com `{ schemaVersion: 1, products: [] }` para o app abrir normalmente e ressincronizar os dados a partir da VPS.
  4. Adicionar testes unitários cobrindo `registry.json` zerado/truncado, recuperação via `registry.bak.json` e fallback limpo.

## P1 · Ignorar itens de "Salvos para mais tarde" (`#sc-saved-cart`) ao ler o carrinho da Amazon

- **Status:** Implementado.
- **Registrado em:** 2026-11-28
- **Arquivos afetados:** `interface/server/amazon-checkout.mjs` (`cartLine`, `parser.cart`), `interface/server/amazon-purchase.mjs`, `interface/server/purchase-simulation.mjs`
- **Problema observado:**
  Na tentativa de compra `c393f90b` (28/11/2026 às 14:05), o carrinho ativo (`#sc-active-cart`) estava vazio, mas a conta possuía 1 item em "Salvos para mais tarde" (`#sc-saved-cart`). Como `cartLine = '.sc-list-item[data-asin][data-itemid]'` captura itens de toda a página e itens salvos para mais tarde não possuem `data-isselected="0"|"1"`, a leitura inicial falhou com `"Seleção do carrinho inicial da Amazon não verificável."`.
- **Correção planejada:**
  1. Restringir a leitura de itens do carrinho da Amazon em `parser.cart` (e seletores de desmarcar/incrementar em `amazon-purchase.mjs`) apenas ao carrinho ativo (`#sc-active-cart` / excluindo `#sc-saved-cart` e `#sc-secondary-list`).
  2. Incluir um item simulado em `#sc-saved-cart` (sem `data-isselected`) nas simulações de compra da Amazon (`purchase-simulation.mjs`) e em `amazon-purchase.test.mjs` para evitar regressão.

## P2 · Detectar automaticamente a plataforma (Amazon / Mercado Livre) pelo link ao adicionar produto

- **Status:** Implementado.
- **Registrado em:** 2026-11-28
- **Arquivos afetados:** `interface/app.js`, `interface/index.html`, `interface/server/model.mjs`
- **Problema observado:**
  Atualmente, ao adicionar um novo produto no Vigia, o usuário precisa selecionar manualmente a plataforma (Amazon ou Mercado Livre) mesmo que o próprio link colado já identifique inequivocamente a loja (`amazon.com.br` / `www.amazon.com.br` vs. `mercadolivre.com.br` / `www.mercadolivre.com.br` / `produto.mercadolivre.com.br`).
- **Melhoria planejada:**
  1. Inferir automaticamente `store` (`amazon` ou `ml`) a partir do hostname do link em `productIdentity` / `productInput` (no backend) e ao colar/digitar o link no formulário (no frontend).
  2. Remover a necessidade de seleção manual de plataforma no fluxo de cadastro (exibindo apenas um badge/indicador visual da loja detectada automaticamente e ajustando os campos específicos, como `expectedSellerId` no ML).
  3. Adicionar testes cobrindo cadastro sem `store` explícito (auto-detecção por URL) e validação de links de domínios não suportados.

## P1 · Suportar compra na Amazon pela Buy Box quando não houver botão "Outros vendedores" (`#aod-ingress-link`)

- **Status:** Pendente.
- **Registrado em:** 2026-11-29
- **Arquivos afetados:** `interface/server/amazon-purchase.mjs`, `interface/server/purchase-simulation.mjs`, `interface/test/amazon-purchase.test.mjs`
- **Problema observado:**
  Na tentativa de compra `1fa8e4ac` (28/11/2026 às 23:08, Minilata Umbreon `B0CXWVF4G2` por R$ 77,99), a `Amazon.com.br` era a única vendedora do produto (`totalVisivel: 1`, `totalInformado: 0`). Nessa condição, a página `/dp/:asin` exibe apenas a Buy Box principal (`#desktop_qualifiedBuyBox` com `#add-to-cart-button`) e não renderiza o link `#aod-ingress-link` (`#olpLinkWidget_feature_div` vazio), fazendo a compra falhar por timeout com `"Outros vendedores indisponível para esta oferta."`.
- **Correção planejada:**
  1. Em `amazon-purchase.mjs`: quando `#aod-ingress-link` não estiver disponível na página `/dp/:asin`, validar a oferta diretamente na Buy Box antes de clicar em `#add-to-cart-button` — confirmando explicitamente vendedor (`#merchantInfoFeature_feature_div`), envio (`#fulfillerInfoFeature_feature_div`), ausência de link de vendedor terceiro quando `AMAZON_DIRECT`, preço unitário igual a `unitCents`, limites de quantidade e `offerListingID` (`oid`) no formulário `#addToCart`.
  2. Manter a revalidação estrita no carrinho (`/cart` via `validateAmazonCart`: `asin`, `oid`, `sellerId`, estoque, quantidade e preço) após adicionar pela Buy Box.
  3. Cobrir o cenário de oferta única sem `#aod-ingress-link` em `purchase-simulation.mjs` e `amazon-purchase.test.mjs`.

## P2 · Salvar HTML completo das páginas com falha no diagnóstico de compra (Amazon e Mercado Livre)

- **Status:** Pendente.
- **Registrado em:** 2026-11-29
- **Arquivos afetados:** `interface/server/amazon-diagnostics.mjs`, `interface/server/amazon-purchase.mjs`, `interface/server/purchase-runner.mjs`
- **Problema observado:**
  Em falhas de compra na Amazon (`saveAmazonFailureHtml`), o Vigia salva apenas um relatório sanitizado com o HTML escapado dentro de `<pre>` (sem `input[type="hidden"]` e com textos trocados por `[ocultado]`), impedindo inspecionar os dados reais da página que causou o erro. No Mercado Livre (`purchase-runner.mjs`), não há salvamento automático do HTML completo das páginas no momento de falhas de compra.
- **Melhoria planejada:**
  1. Salvar o HTML completo (bruto, no estado exato do momento da falha) das páginas envolvidas em erros de compra tanto na Amazon quanto no Mercado Livre na pasta local `diagnostics/`.
  2. Manter o resumo/timeline da falha associado aos arquivos salvos para facilitar a análise rápida do ponto exato de quebra.
  3. Garantir persistência estritamente local (sem envio automático para a VPS) e adicionar testes cobrindo o salvamento dos HTMLs completos em falhas de ambas as plataformas.

