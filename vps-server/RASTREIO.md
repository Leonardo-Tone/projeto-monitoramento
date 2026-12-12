# Rastreio no servidor Vigia

Atualize a pasta vps-server incluindo rastreio.mjs e reinicie o serviço. A inicialização cria as tabelas rastreio_devices e rastreio_preferences no SQLite existente. As rotas exigem sessão desktop. A lista de acessos continua compartilhada.

## Publicação para Windows

1. No Rastreio, gere o instalador com npm ci e npm run dist:win. Valide o executável em ambiente isolado com Rastreio.exe --smoke-test e RASTREIO_SMOKE_DATA_DIR apontando para uma pasta temporária.
2. Execute node scripts/release.mjs admin "Notas da versão". Use um número de versão novo para cada pacote e mantenha o mesmo arquivo na promoção para stable.
3. Dentro de RELEASES_DIR crie o subdiretório rastreio. Copie primeiro o instalador e depois o admin.json, publicando o JSON por renomeação atômica. Mantenha esses arquivos fora da raiz de downloads do Vigia.
4. Teste com um administrador. Para liberar aos demais, gere stable.json com node scripts/release.mjs stable "Notas da versão" e publique da mesma maneira. Retire admin.json se quiser que os administradores usem o canal estável. Para suspender a oferta, retire o respectivo manifesto. Pacotes já baixados podem estar prontos para instalar.
5. Instale a primeira versão compatível manualmente. Os clientes 0.1.0 ainda não consultam o canal. As versões seguintes fazem download autenticado, verificam SHA-256 e instalam ao sair ou ao escolher Instalar e reiniciar. O X continua minimizando para a bandeja.

A instalação local do cliente guarda os dados do WhatsApp. Só nome do computador, identificador aleatório da instalação, versão, tema e opções gerais do funil são enviados em /api/rastreio/sync. A lista de computadores mostra os 20 mais recentes por conta. O servidor mescla apenas os campos enviados. Uma edição feita offline fica em memória até sincronizar ou fechar o aplicativo.

Para testar a integração, defina VIGIA_SERVER_PATH com o caminho absoluto de vps-server/server.mjs e execute npm test no Rastreio. Os testes usam banco em memória e instalações simuladas.
