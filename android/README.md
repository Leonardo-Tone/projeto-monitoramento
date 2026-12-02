# Vigia Android (Kotlin + Jetpack Compose)

Aplicativo Android de controle remoto, acompanhamento em tempo real e alarmes em 4 níveis para o sistema **Vigia**.

## Pré-requisitos para compilar o APK

1. **Android Studio** (Ladybug / Meerkat ou superior, já traz JDK 17 e Android SDK 35 embutidos).
2. **URL do seu `vps-server`:** edite `VIGIA_DEFAULT_VPS_URL` em [gradle.properties](gradle.properties) com a URL HTTPS do seu Tailscale Funnel (ex.: `https://meu-notebook.tail12345.ts.net`).
3. **Firebase Cloud Messaging (FCM) — para notificações com o app fechado:**
   - Crie um projeto gratuito no [Firebase Console](https://console.firebase.google.com/) e registre o app Android com `applicationId`: **`com.vigia.app`**.
   - Baixe `google-services.json` e coloque em `android/app/google-services.json`.
   - Gere a chave de conta de serviço (`service-account.json`) no Firebase e configure `FCM_SERVICE_ACCOUNT_PATH` no `vps-server/.env`.
   - *(O projeto também compila sem `google-services.json` para testes locais, pois o plugin `com.google.gms.google-services` é aplicado condicionalmente).*

## Como gerar o APK no Android Studio

1. Abra a pasta `android/` no Android Studio (`File → Open`).
2. Aguarde o Gradle Sync baixar as dependências.
3. Conecte seu celular via USB (Depuração USB) e clique em **Run** — ou gere o APK distribuível em **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

## Fluxo de uso no celular

1. **Login Google:** toque em **Entrar com Google** (valida na allowlist do `vps-server` e retorna via deep link `vigia://auth/callback`).
2. **Pareamento QR Code:** no computador, abra **Configurações → Conectar dispositivos → Gerar QR Code** e escaneie pelo celular.
3. **Permissões de Alarme Extremo (Android 14+):** em **Configurações → Permissões**, libere Notificações e *Alarme em Tela Cheia* (`USE_FULL_SCREEN_INTENT`), e use **Testar Alarme** para validar.
4. **Compartilhar direto da Amazon / Mercado Livre:** no app da loja, toque em **Compartilhar → Vigia** para abrir o cadastro já preenchido.
