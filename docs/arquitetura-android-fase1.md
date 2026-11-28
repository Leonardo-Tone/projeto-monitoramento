# Arquitetura — Fase 1: Aplicativo Android Vigia

Este documento consolida as decisões arquiteturais para o **Vigia Android** (Kotlin + Jetpack Compose) integrado ao **`vps-server`** e ao painel local (**`interface/` + `desktop/`**).

---

## 1. Visão Geral e Topologia

O aplicativo Android **não executa monitoramento nem compras**. Ele atua como controle remoto autenticado, painel de status ao vivo e receptor de alarmes. Toda a comunicação fora de casa (4G/5G) passa pelo **`vps-server`** (já exposto via Tailscale Funnel).

```mermaid
flowchart LR
    subgraph PCs["Computadores do Usuário (1 ou mais PCs)"]
        PC1["Vigia Desktop #1<br/>Monitoramento + Compra"]
        PC2["Vigia Desktop #2<br/>Monitoramento + Compra"]
    end

    subgraph VPS["vps-server (Node.js + SQLite + Tailscale Funnel)"]
        API["REST API + SSE Stream"]
        DB[("SQLite<br/>configs, deltas, claims, devices")]
        FCMClient["FCM HTTP v1<br/>(zero deps via node:crypto)"]
    end

    subgraph Mobile["Android App (Kotlin + Jetpack Compose)"]
        UI["UI: Produtos, Configs, Status"]
        Share["Share Intent<br/>(Amazon / ML)"]
        Alarm["AlarmService +<br/>FullScreenIntent"]
    end

    FCM["Firebase Cloud Messaging"]

    PC1 <-->|"SSE + Deltas + Purchase Claim"| API
    PC2 <-->|"SSE + Deltas + Purchase Claim"| API
    API <--> DB
    API --> FCMClient --> FCM -->|"Push (tela bloqueada)"| Alarm
    UI <-->|"HTTPS Bearer + SSE"| API
    Share --> UI
```

### Princípios-chave
- **Zero dependências externas no `vps-server`:** mantemos Node.js nativo + SQLite nativo (inclusive SSE e assinatura JWT RS256 para o FCM HTTP v1 via `node:crypto`).
- **Baixo consumo computacional:** separação estrita entre **Configuração** (muda pouco) e **Telemetria/Estado ao vivo** (atualizada apenas por **delta** quando algum valor realmente muda).
- **Segurança por pareamento:** mesmo logado com a mesma conta Google, um celular só acessa e altera os dados depois de pareado via QR Code gerado em um PC daquela conta — e pode ser revogado pelo PC a qualquer momento.

---

## 2. Autenticação Google e Pareamento via QR Code

### 2.1. Login Google no Android
Aproveitamos integralmente o fluxo OAuth + allowlist (`allowed_emails`) já existente no `vps-server`:
1. O app já vem com a **URL padrão do `vps-server`** configurada no build (com opção discreta *"Alterar servidor"* na tela de login, caso a URL do Tailscale mude).
2. O usuário toca em **Entrar com Google**. O app abre **Chrome Custom Tabs** apontando para:
   `GET /auth/google/start?callback=vigia://auth/callback`
3. No `vps-server`, estendemos `isValidLocalCallback()` para aceitar também o deep link exato `vigia://auth/callback`.
4. Após validar o Google OAuth + `allowed_emails`, o `vps-server` redireciona para `vigia://auth/callback?code=...`.
5. O app troca o `code` em `POST /api/auth/exchange` (passando `deviceLabel` e `deviceType: "android"`), recebe o `sessionToken` e o armazena criptografado no **Android Keystore / EncryptedSharedPreferences**.

### 2.2. Pareamento via QR Code (PC ↔ Celular)
Após o login Google, se o celular ainda não estiver pareado, exibe a tela com o botão **Ler QR Code**:

1. **No PC (`interface/` → Configurações → Conectar dispositivos):**
   - O usuário clica em **Gerar QR Code**.
   - O PC chama `POST /api/devices/pairing-token` (autenticado com a sessão do PC).
   - O `vps-server` gera um `pairingToken` de **uso único** com validade curta (**2 minutos**) vinculado ao `user_id` e `pc_id` daquele computador.
   - O PC renderiza o QR Code contendo JSON compacto:
     ```json
     { "v": 1, "vpsUrl": "https://...", "token": "<pairingToken>" }
     ```
2. **No Android (CameraX + ML Kit Barcode):**
   - Lê o QR Code, valida que `vpsUrl` coincide com o servidor atual (ou oferece trocar/reautenticar se divergir).
   - Envia `POST /api/devices/pair` com o Bearer token do celular + `{ token, deviceName, fcmToken }`.
   - O `vps-server` valida:
     - Token existe, não expirou e não foi usado;
     - **`user_id` do celular === `user_id` do PC** (bloqueia contas diferentes);
   - Cria o registro em `paired_devices` e emite um evento SSE para o PC atualizar a lista de dispositivos conectados em tempo real.
3. **Revogação no PC:**
   - Na aba **Conectar dispositivos**, o PC lista todos os celulares pareados (nome, data do pareamento, último acesso) com botão **Desconectar**.
   - Ao desconectar (`DELETE /api/devices/:deviceId`), a VPS revoga a sessão e o `fcmToken` daquele aparelho imediatamente.

---

## 3. Sincronização Leve e Estratégia Multi-PC

Todos os PCs logados na mesma conta Google **compartilham a mesma lista de produtos e configurações**, e cada PC executa seu monitoramento independentemente.

### 3.1. Separação entre Configuração e Telemetria (economia de recursos)

| Camada | O que guarda | Frequência de escrita | Mecanismo |
| :--- | :--- | :--- | :--- |
| **Configuração** (`user_data`) | Lista de produtos cadastrados (URL, nome, alvo, quantidade, `alert`, `auto`, `notificationOverride`) e `settings` (disponibilidade, pagamento, níveis de alarme, **estado do monitoramento `running`/`paused` e intervalo de 15s a 120s**). | Baixa (só quando o usuário edita no PC ou no Android) | `PUT /api/user/data` (com controle de versão `baseVersion` para evitar sobrescrita cega) + notificação instantânea via **SSE** (`config_updated`). |
| **Telemetria / Estado ao vivo** (`product_runtime_state`) | Preço atual, disponibilidade, vendedor, frete, elegibilidade, erro, `lastCheckedAt`, `reportedByPcId`. | Apenas quando **algum campo relevante muda** | `PATCH /api/runtime/deltas` (com **debounce/batching de 1–2s** no PC para agrupar mudanças simultâneas em 1 única requisição). |
| **Presença e Perfis** (`pc_devices`) | PC online/offline, versão do Vigia, status somente-leitura dos perfis (Amazon/ML monitoramento e compra: `ok` / `expired` / `unconfigured`). | Heartbeat leve a cada **60s** ou imediato se o status de algum perfil mudar | `POST /api/pcs/heartbeat` |

> [!TIP]
> **Por que essa estratégia é mais barata e segura?**
> Hoje `PUT /api/user/data` envia o JSON inteiro de todos os produtos. Separando configuração de telemetria:
> 1. Um ciclo de monitoramento que não encontrou mudança de preço/estoque gera **0 requisições** para a VPS.
> 2. Edições feitas no celular com o PC desligado ficam salvas na VPS (`version + 1`); quando o PC liga, ele faz pull da configuração antes de retomar o monitoramento, sem perder nada.
> 3. **SSE (`GET /api/events/stream`)** mantém 1 conexão HTTP ociosa por cliente (~KB de RAM) e acorda PCs e celulares abertos em **< 1 segundo** quando há mudança, sem polling agressivo. (Com fallback automático de reconexão exponencial + resync ao reconectar).

### 3.2. Controle Remoto de Monitoramento, Intervalo Configurável e Defasagem Multi-PC

O usuário pode **Iniciar / Pausar o monitoramento** diretamente pelo app Android (ou por qualquer PC) e escolher o **intervalo entre atualizações** (`settings.monitoring.intervalSeconds`), com limites validados de **15 segundos (mínimo)** a **120 segundos / 2 minutos (máximo)**.

Quando houver **mais de um PC online** na mesma conta Google, o `vps-server` distribui os PCs em **slots defasados** para aumentar a taxa efetiva de amostragem sem sobrecarregar cada máquina individual:

- Se existem $N$ PCs online (ordenados deterministicamente por `created_at, pc_id`) e o intervalo configurado é $T$ segundos, o PC de índice $i \in \{0, \dots, N-1\}$ recebe:
  $$\text{offsetMs} = \left\lfloor \frac{i}{N} \cdot T \cdot 1000 \right\rfloor$$
- **Exemplo ($T = 30\text{s}$):**
  - Com **2 PCs**: PC #1 roda em `0s, 30s, 60s...` e PC #2 em `15s, 45s, 75s...` → **amostragem efetiva a cada 15s**.
  - Com **3 PCs**: PC #1 em `0s`, PC #2 em `10s`, PC #3 em `20s` → **amostragem efetiva a cada 10s**.
- **Execução e realinhamento suave:**
  - Ao disparar **Iniciar** pelo celular (`POST /api/monitoring/control` com `{ action: "start" | "stop" }`), a VPS grava o novo estado e envia um evento SSE (`monitoring_schedule`) contendo `{ running, intervalMs, activePcCount, slotIndex, offsetMs, epochMs }`.
  - O PC #1 inicia imediatamente (`offsetMs = 0`), e os demais aguardam seu `offsetMs` antes do primeiro ciclo.
  - Se um PC entrar online ou ficar offline (heartbeat expirar após ~90s), a VPS recalcula os slots e emite um novo `monitoring_schedule` via SSE; cada PC ajusta o próximo agendamento **sem interromper um ciclo já em execução**.

### 3.3. Coordenação de Compra Multi-PC (Lock Atômico na VPS)

Como vários PCs monitoram os mesmos produtos e **"o PC que descobrir primeiro realiza a compra"**, precisamos impedir compra duplicada quando 2 PCs detectam a oferta quase ao mesmo tempo:

```mermaid
sequenceDiagram
    participant PC1 as Vigia PC #1
    participant PC2 as Vigia PC #2
    participant VPS as vps-server (SQLite)
    participant App as Android App (FCM)

    Note over PC1,PC2: Ambos detectam preço abaixo do alvo (200ms de diferença)
    PC1->>VPS: POST /api/purchases/claim (productId, pcId=PC1)
    VPS-->>PC1: 200 OK { granted: true, claimId }
    PC2->>VPS: POST /api/purchases/claim (productId, pcId=PC2)
    VPS-->>PC2: 409 Conflict { granted: false, owner: PC1 }
    Note over PC2: Aborta compra silenciosamente
    PC1->>PC1: Executa checkout na loja
    PC1->>VPS: POST /api/purchases/claim/:id/complete (status, pixCode, total)
    VPS->>App: Push FCM (COMPRA_REALIZADA / PIX_GERADO)
```

- **Regra do Lock (SQLite transacional):**
  - Só existe 1 claim `in_progress` por `productId` (com TTL/lease de segurança, ex.: 3 minutos, caso o PC caia no meio do checkout).
  - Após `completed`, aplica-se a janela de cooldown para evitar recompras imediatas pelo outro PC.
  - Se o `vps-server` estiver fora do ar (modo offline), o PC segue a trava local já existente em `PurchaseManager` (com aviso no log de que não houve coordenação multi-PC).

---

## 4. Sistema de Notificações em 4 Níveis (FCM + Alarme Extremo)

### 4.1. Os 4 Níveis de Alarme no Android

| Nível | Comportamento Android | Uso típico |
| :--- | :--- | :--- |
| **1. Normal** | `NotificationChannel` padrão (`IMPORTANCE_DEFAULT`), som curto de notificação, dispensável ao deslizar. | Avisos informativos, erro temporário, sessão expirada. |
| **2. Persistente** | `setOngoing(true)` + botão explícito *"Dispensar"* (não sai ao deslizar), som padrão. | Produto voltou a ficar disponível, status que exige ciência. |
| **3. Forte (Intermediário)** | `IMPORTANCE_HIGH` (heads-up na tela), padrão de vibração reforçado + som mais longo/destacado, persistente até interação. | Alvo atingido em produtos de prioridade média. |
| **4. Extremo (Nível Chamada)** | `ForegroundService` + **`FullScreenIntent`** (abre tela cheia estilo chamada/despertador por cima da tela bloqueada), áudio via `AudioAttributes.USAGE_ALARM` em **loop contínuo** + vibração contínua até o usuário tocar em *"Silenciar / Abrir"*, com opção de furar *Não Perturbe* (`setBypassDnd`). | Alvo atingido crítico, compra automática realizada, **PIX gerado aguardando pagamento**. |

> [!IMPORTANT]
> **Requisitos do Android 14+ para o Nível Extremo:**
> - O app solicitará explicitamente `POST_NOTIFICATIONS` e `USE_FULL_SCREEN_INTENT` (no onboarding pós-pareamento) e enviará **mensagens FCM do tipo `data-only` com `android.priority = "high"`**, garantindo que o `FirebaseMessagingService` do app acorde em *Doze Mode* e dispare o canal/serviço de alarme correto.

### 4.2. Regra de Resolução (Global + Override por Produto)
- **Configuração global por tipo de evento** (em `settings.notifications`):
  - `ALVO_ATINGIDO` (padrão: `extreme`)
  - `DISPONIBILIDADE_CONFIRMADA` (padrão: `persistent`)
  - `COMPRA_REALIZADA` (padrão: `strong`)
  - `PIX_GERADO` (padrão: `extreme`)
  - `PERFIL_SESSAO_EXPIRADA` (padrão: `normal`)
- **Sobrescrita opcional por produto** (`product.notificationLevel`):
  - `inherit` (padrão — segue a regra global do evento) ou força `normal` / `persistent` / `strong` / `extreme` para eventos daquele produto.
- **Deduplicação na VPS:** como vários PCs podem observar o mesmo evento (ex.: `ALVO_ATINGIDO`), o `vps-server` deduplica o disparo de push por `(userId, productId, eventType, fingerprint)` em uma janela curta para o celular **não tocar duas vezes** pelo mesmo achado.

---

## 5. Escopo de Telas e Recursos do App Android (Kotlin + Jetpack Compose)

1. **Login Google** — tela limpa com botão Google (Chrome Custom Tabs) + opção avançada para URL da VPS.
2. **Pareamento QR Code** — câmera (CameraX + ML Kit) + instruções claras de onde gerar no PC.
3. **Onboarding de Permissões** — guia rápido para liberar Notificações, Alarme em Tela Cheia (`USE_FULL_SCREEN_INTENT`) e botão de *"Testar Alarme Extremo"*.
4. **Produtos (Home)** — botão rápido de **Iniciar / Pausar monitoramento** no topo (mostrando quantos PCs estão ativos e a amostragem efetiva, ex.: *"2 PCs · 15s efetivos"*), lista com preço atual, disponibilidade, loja (Amazon/ML), vendedor, última atualização, badge de erro/status, busca/filtro, FAB `+` para adicionar.
   - **Share Intent nativo:** ao clicar em *Compartilhar* no app da Amazon ou Mercado Livre e escolher **Vigia**, o app já abre o formulário de cadastro com o link preenchido e a plataforma detectada automaticamente.
5. **Adicionar / Editar Produto** — URL (auto-detecção Amazon/ML), nome, preço limite, quantidade, toggles de alerta/compra automática, `expectedSellerId` (ML) e nível de notificação (`Herdar` / 4 níveis).
6. **Configurações** — **intervalo de atualização (15s a 2 min)**, disponibilidade (regras Amazon/ML), método de pagamento (apenas preferências suportadas pelo Vigia, sem dados sensíveis de cartão), matriz dos 4 níveis de notificação por evento.
7. **PCs e Perfis (Somente Leitura)** — lista de PCs conectados (online/offline, última sincronização) e status dos perfis de monitoramento e compra (Amazon / ML) de cada PC.
8. **Histórico de Eventos e Compras** — alertas recentes, compras concluídas, e acesso rápido para copiar código PIX quando houver `PIX_GERADO`.
9. **Atualização do APK (Uso Fechado)** — checagem em `GET /api/updates/latest?platform=android` no `vps-server` para avisar e baixar novas versões do APK para você e seus amigos.

---

## 6. Novas Tabelas no SQLite (`vps-server/db.mjs`)

- `pc_devices`: `pc_id`, `user_id`, `name`, `app_version`, `profiles_status_json`, `last_seen_at`, `created_at`
- `pairing_tokens`: `token_hash`, `user_id`, `pc_id`, `expires_at`, `used_at`
- `paired_devices`: `device_id`, `user_id`, `pc_id`, `session_token_hash`, `device_name`, `platform`, `fcm_token`, `created_at`, `last_seen_at`, `revoked_at`
- `product_runtime_state`: `(user_id, product_id)` PK, `price`, `available`, `eligible`, `seller`, `delivery`, `freight`, `error`, `observation`, `last_checked_at`, `reported_by_pc_id`, `updated_at`
- `purchase_claims`: `claim_id`, `user_id`, `product_id`, `pc_id`, `status` (`in_progress` | `completed` | `pix_pending` | `failed`), `details_json`, `created_at`, `lease_expires_at`, `finished_at`
- `notification_events`: `event_id`, `user_id`, `product_id`, `event_type`, `dedupe_key`, `payload_json`, `created_at`

---

## 7. Roadmap de Implementação

| Fase | Escopo | Entregável |
| :--- | :--- | :--- |
| **Etapa 1 — `vps-server`** | Deep link OAuth (`vigia://auth/callback`), pareamento QR, gestão de dispositivos, SSE (`/api/events/stream`), controle remoto de monitoramento + cálculo de defasagem multi-PC (`intervalSeconds` 15–120s), deltas de telemetria, lock atômico de compra (`/api/purchases/claim`), módulo FCM HTTP v1 (zero deps) e manifest Android em `/api/updates/latest`. | Backend pronto e coberto por testes automatizados (`vps.test.mjs`). |
| **Etapa 2 — PC (`interface/`)** | Tela *"Conectar dispositivos"* (gerar QR + listar/revogar celulares), cliente SSE para aplicar mudanças e comandos start/stop em < 1s, suporte a intervalo configurável (15–120s) + offset de defasagem nos ciclos, envio de telemetria apenas por delta + heartbeat de perfis, integração do `PurchaseManager` com `/api/purchases/claim`. | Desktop sincronizado em tempo real e pronto para multi-PC. |
| **Etapa 3 — Android (`android/`)** | Projeto Kotlin + Jetpack Compose: Login Google, leitura QR, controle iniciar/parar monitoramento, CRUD de produtos + Share Intent, configurações (intervalo 15s–2min, disponibilidade, pagamento, alarmes), visualização de PCs/perfis, FCM + 4 níveis de notificação (incluindo tela cheia de alarme extremo) e updater de APK. | APK instalável de ponta a ponta. |

---

## Pré-requisito externo (para o FCM na Etapa 1/3)
Para o push funcionar com o app fechado, você precisará apenas criar **1 projeto gratuito no Firebase Console**, ativar o Cloud Messaging e baixar:
1. O arquivo `google-services.json` (vai no projeto Android).
2. Uma chave de conta de serviço JSON (`service-account.json`, vai no `vps-server/.env` como `FCM_SERVICE_ACCOUNT_PATH`).
