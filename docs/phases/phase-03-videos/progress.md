# phase-03-videos — Progress

**Status:** completed
**SIs:** 16/16 completed

### SI-03.1 — Infra: storage, Redis e FFmpeg no ambiente Docker
- **Status:** completed
- **Tests:** no tests
- **Observations:**
  - A porta 9000 do host já está ocupada nesta máquina por outro container (Portainer). As portas do MinIO no `compose.yaml` ficaram parametrizadas (`MINIO_API_PORT`, padrão `9000`; `MINIO_CONSOLE_PORT`, padrão `9001`) e o `.env` local define `MINIO_API_PORT=9100`. O critério do health check foi verificado em `http://localhost:9100/minio/health/live`. O SI-03.2 precisa documentar essas chaves no `.env.example` e, nesta máquina, usar `S3_PUBLIC_ENDPOINT=http://localhost:9100`.
  - Imagem do MinIO fixada no digest `sha256:a297e7c5…7096` (versão `RELEASE.2026-12-07T00-10-36Z`); Redis em `redis:7.4-alpine`; FFmpeg 5.1.9 do Debian, com `libx264`, `libvpx` e `aac`.
  - Versões instaladas: `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` `^3.1188.0`, `bullmq` `^6.7.13`, `@nestjs/bullmq` `^11.0.5`, `ioredis` `^5.11.1`. O `library-refs.md` foi levantado contra 3.1183.0 e 6.7.10.
  - O critério "`GET /` retorna `200`" foi verificado com `test/app.e2e-spec.ts`, sem subir o servidor de desenvolvimento.
  - Fora de escopo: o `npm audit` reporta 105 vulnerabilidades (1 baixa, 76 moderadas, 24 altas, 4 críticas). A contagem é idêntica à do lockfile anterior ao SI-03.1 (conferido com `npm audit --package-lock-only`), então as dependências desta fase não acrescentaram nenhuma.
  - A atualização da seção de storage do guia de testes, exigida pela revisão de 2026-12-09 da TD-18 antes do `/implement`, já está nesta branch: commit `7303deb`, PR #3, por edição direta, sem tarefa em `docs/tasks/`. O guia agora manda testar storage contra o servidor S3 real do Compose, em linha com a TD-18.

### SI-03.2 — Configuração de storage, fila e limites de upload
- **Status:** completed
- **Tests:** 15 passing (`src/config/env.validation.integration-spec.ts`)
- **Observations:**
  - `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY` passam a ser obrigatórias: quem já tem um `.env` precisa acrescentá-las, senão a aplicação e os testes que sobem o `AppModule` não iniciam. O `.env` local desta máquina recebeu as duas chaves (credenciais do MinIO do Compose) e `S3_PUBLIC_ENDPOINT=http://localhost:9100`.
  - O `.env.example` também documenta `MINIO_API_PORT` e `MINIO_CONSOLE_PORT`, pendentes do SI-03.1.
  - Além do que o plano lista, o schema limita a validade das URLs assinadas a 604800 segundos (7 dias, o máximo de uma assinatura SigV4) e exige que os endpoints sejam URLs.
  - O `requiredEnv` do teste existente ganhou as duas chaves de S3; sem isso os quatro testes de `SWAGGER_ENABLED` passariam a falhar.
  - `ConfigModule.forRoot` é assíncrono no `@nestjs/config` 4.0.3: a falha de validação chega como promise rejeitada, não como erro síncrono (1 tentativa de correção no teste de bootstrap).

### SI-03.3 — StorageModule: clientes S3 e bootstrap dos buckets
- **Status:** completed
- **Tests:** 6 passing (`src/storage/storage.module.spec.ts`, `src/storage/storage-bootstrap.service.integration-spec.ts`)
- **Observations:**
  - **Mudança de decisão durante o SI.** O MinIO não suporta a ação de ciclo de vida `AbortIncompleteMultipartUpload` (documentado na página de compatibilidade S3 e confirmado no servidor local: `400 InvalidArgument`; junto com outra ação a regra é aceita, mas a ação é descartada em silêncio). Por decisão do usuário em 2026-12-09, o bootstrap deixou de enviar regra de ciclo de vida e o serviço `minio` do Compose passou a definir `MINIO_API_STALE_UPLOADS_EXPIRY=168h`. Registrado como revisão de 2026-12-09 na TD-05; o plano foi ajustado no SI-03.3 (ação 3, linha de testes e critério de aceite), no layout de storage e no SI-03.16 (o README passa a documentar a regra que o bucket precisa em AWS S3).
  - A configuração `MINIO_API_STALE_UPLOADS_EXPIRY` existe no binário em uso e o servidor inicia sem erro com ela, mas o descarte após 7 dias não foi observado: não há como exercitá-lo em teste.
  - CORS (ação 4): o MinIO responde CORS para todos os buckets por padrão e não implementa as operações de CORS por bucket, então não há configuração a aplicar. O teste de integração comprova o preflight e a exposição do header `ETag`.
  - O `StorageModule` ainda não está no grafo do `AppModule`; ele entra pelo `VideosModule` no SI-03.7, e só então o bootstrap roda na subida da API.
  - Além do plano: os dois clientes S3 são encerrados no `onModuleDestroy` do módulo, para não deixar conexões abertas ao fim dos testes; a fábrica dos clientes ficou em `src/storage/s3-client.factory.ts`.
  - Corrigido no SI-03.4: a documentação do MinIO diz que `ListMultipartUploads` exige o nome exato do objeto como prefixo, mas o servidor em uso lista os uploads do bucket inteiro sem prefixo (verificado). O helper `src/test/storage.ts` funciona como está.
  - O `Last sync` das seis specs em `nestjs-project/specs/` foi recarimbado depois da edição do plano; a mudança não toca nenhum SI de controller, então o conteúdo das specs não mudou.
  - Fora de escopo: o `context.md` da fase está desatualizado em relação ao documento de decisões (revisão da TD-05) e ao guia de testes.

### SI-03.4 — StorageService: multipart, objetos e URLs assinadas
- **Status:** completed
- **Tests:** 15 passing (`src/storage/storage.service.integration-spec.ts` — 14; `src/storage/storage.module.spec.ts` — 1)
- **Observations:**
  - Comportamento do MinIO verificado no servidor: o `ETag` devolvido no envio da parte e o da listagem são iguais e vêm entre aspas; `etag` divergente ou parte ausente na conclusão respondem `InvalidPart`; upload inexistente responde `NoSuchUpload` na listagem e na conclusão.
  - **Abortar um upload inexistente não falha no MinIO** (responde sucesso); em AWS S3 responde `NoSuchUpload`, que o serviço traduz para `StorageUploadNotFoundError`. O SI-03.11 precisa tratar os dois casos como "já cancelado".
  - Escolhas além do texto do plano: `presignUploadPart` e `presignDownload` devolvem `{ url, expiresAt }`, com `expiresAt` igual ao instante exato em que o storage deixa de aceitar a URL (a data da assinatura é fixada em segundos inteiros); `deleteObject` recebe `'videos' | 'thumbnails'` em vez do nome do bucket; `listParts` aceita o tamanho de página como terceiro parâmetro opcional (padrão 1000), o que permitiu testar a paginação com três partes; lista de partes vazia é recusada com `StorageInvalidPartsError` sem chamar o storage.
  - O nome de arquivo do download vai em `Content-Disposition` com um nome ASCII de reserva e `filename*` em UTF-8, para nomes com acento.
  - A URL interna (worker) usa a mesma validade de `S3_DOWNLOAD_URL_EXPIRES_SECONDS` (900 s). O plano não define outra; avaliar no SI-03.13 se basta para vídeos grandes.
  - O `StorageModule` passou a exportar o `StorageService`.

### SI-03.5 — Entidade Video e migration
- **Status:** completed
- **Tests:** 10 passing (`src/videos/entities/video.entity.integration-spec.ts` — 8; `src/database/migrations.integration-spec.ts` — 2); os dez arquivos de teste existentes que receberam `Video` na lista de entidades também passam (63 testes)
- **Observations:**
  - **Deadlock no teste das migrations, corrigido.** O `beforeAll` apagava as tabelas em paralelo (`Promise.all`, código anterior a esta fase); com a chave estrangeira nova entre `videos` e `channels`, dois `DROP TABLE ... CASCADE` entraram em deadlock na primeira execução, deixaram o banco compartilhado sem as tabelas e derrubaram as outras suítes. O teste agora apaga uma tabela por vez. O banco foi reparado pela própria suíte e terminou com as três migrations aplicadas.
  - Além do plano: dez arquivos de teste existentes (`auth`, `users`, `channels`) passaram a incluir `Video` na lista de entidades do data source. É consequência do lado inverso `videos` em `Channel`: o TypeORM exige a entidade relacionada na lista.
  - Fora de escopo (sugestão de tarefa): essa lista de entidades está repetida em onze arquivos de teste; uma lista única em `src/test/` evitaria editar todos a cada entidade nova.
  - A migration foi gerada pela CLI (`1796871731753-CreateVideos`) e apenas formatada com o Prettier; o SQL não foi editado.
  - `failure_reason` ficou como `varchar` simples na entidade; os valores `INVALID_MEDIA` e `PROCESSING_FAILED` entram como constantes no SI que os grava.
  - O teste de compilação do `VideosModule` está previsto no SI-03.7, não neste.
  - As suítes que usam `synchronize` e a CLI de migrations imprimem um aviso de depreciação do driver `pg` (`client.query()` com consulta em andamento). Não verifiquei se o aviso já aparecia antes deste SI.

### SI-03.6 — Fila de processamento: conexão BullMQ e produtor
- **Status:** completed
- **Tests:** 4 passing (`src/videos/processing/video-processing.producer.integration-spec.ts`)
- **Observations:**
  - O `VideoProcessingQueueModule` ainda não é importado por nenhum módulo da API; ele entra pelo `VideosModule` no SI-03.10, quando o `VideosService` passa a publicar o job. Neste SI o `AppModule` só ganhou a conexão raiz (`BullModule.forRootAsync`).
  - O critério "a fila não tem nenhum worker conectado" foi verificado no teste de integração (`queue.getWorkers()` vazio no grafo do módulo produtor, sob o prefixo de testes); o critério "`GET /` retorna `200`" foi verificado com `test/app.e2e-spec.ts` (1 teste passando), sem subir o servidor de desenvolvimento.
  - O helper `src/test/queue.ts` usa o prefixo `streamtube-test` e esvazia a fila com `obliterate({ force: true })`; o teste também esvazia a fila antes da suíte e depois de cada teste.
  - A fábrica da conexão raiz está repetida no `AppModule` e no teste de integração. O módulo do worker (SI-03.14) vai precisar da mesma fábrica; avaliar ali se vale extraí-la.
  - Os dois runs do Jest imprimiram o aviso do Node ``Warning: `--localstorage-file` was provided without a valid path``. Não investiguei a origem nem se já aparecia antes deste SI.

### SI-03.7 — Endpoint POST /videos
- **Status:** completed
- **Tests:** 52 passing (`src/videos/public-id.util.spec.ts` — 3; `src/videos/videos.service.spec.ts` — 29; `src/videos/videos.service.integration-spec.ts` — 7; `src/channels/channels.service.integration-spec.ts` — 5, sendo 2 novos; `src/videos/videos.module.spec.ts` — 1; `test/videos-create.e2e-spec.ts` — 7)
- **Observations:**
  - **O bootstrap do storage agora roda na subida da API.** O `VideosModule` importa o `StorageModule`, então toda suíte que sobe o `AppModule` sem trocar a configuração de storage (`auth`, `swagger`, `app`, `openapi-export`) cria ou confere os buckets de desenvolvimento no MinIO. `test/app.e2e-spec.ts` (1 teste) e `src/openapi-export.integration-spec.ts` (9 testes) foram rodados como verificação e passam; as suítes `auth` e `swagger` ficam para a verificação final.
  - Além do plano: `test/support/video-test-app.ts`, helper compartilhado dos E2E de vídeos (sobe o `AppModule` como no `main.ts` com os buckets e o prefixo de fila de teste, e cria usuário pelo fluxo real de registro, confirmação e login). Os outros cinco E2E desta fase usam o mesmo setup.
  - Além do plano: `src/videos/videos.constants.ts`, com a lista de tipos aceitos (`video/mp4`, `video/webm`) e o máximo de 5 tentativas de `public_id`. O `videosConfig` só carrega tamanho máximo e tamanho de parte.
  - O rascunho é gravado com `insert` e relido na mesma transação, para a resposta trazer exatamente o que o banco guardou (`created_at`, `updated_at`, colunas nulas).
  - Se abortar o multipart upload também falhar na compensação, o erro do abort é só registrado em log e quem chamou recebe o erro original da inserção; as partes órfãs ficam para a limpeza do próprio storage.
  - Além da tabela de testes: o teste de integração cobre também a colisão de `public_id` e a compensação contra o banco e o storage reais (o SAVEPOINT só é provado com PostgreSQL de verdade).
  - Um nome sem extensão ou que começa com ponto (`.mp4`) vira o título inteiro; `content_type` é comparado de forma exata (`VIDEO/MP4` é recusado).
  - Usuário sem canal faz `create` lançar um erro genérico (resposta `500`): todo usuário ganha canal no registro, então o caso é uma invariante quebrada e não tem código no catálogo.
  - 1 rodada de correção de lint depois da primeira execução (dois erros de tipagem em arquivos de teste); os testes já passavam.
  - Fora de escopo (sugestão de tarefa): a detecção de violação de unicidade por coluna está repetida em `channels.service.ts` e `videos.service.ts`; um utilitário único em `src/common/` serviria aos dois.
  - Fora de escopo (para avaliar no SI-03.9): o `ThrottlerGuard` global da Fase 02 limita cada rota a 10 requisições por minuto por IP, e isso vale também para as rotas de `/videos`. Um upload de 10 GiB tem 160 partes; se o cliente pedir as URLs em lotes pequenos, pode bater no limite.
  - O aviso de depreciação do driver `pg` continua aparecendo nas suítes que usam `synchronize`; já aparecia no SI-03.5.

### SI-03.8 — Endpoint GET /videos/:publicId
- **Status:** completed
- **Tests:** 15 passing (`src/videos/videos.service.integration-spec.ts` — 11, sendo 4 novos de `findOwnedByPublicId`; `test/videos-get.e2e-spec.ts` — 4). Também passam `src/videos/videos.service.spec.ts` (29), `src/videos/videos.module.spec.ts` (1) e `test/videos-create.e2e-spec.ts` (7), afetados pela mudança no construtor do service
- **Observations:**
  - O `VideosService` passou a injetar o repositório de `Video` (`@InjectRepository`); a busca com posse é um único `SELECT` com `INNER JOIN` no canal, filtrando por `public_id` e pelo usuário. O teste unitário do SI-03.7 ganhou o provider do repositório.
  - O parâmetro `publicId` não é validado na rota: qualquer valor que não corresponda a um vídeo do usuário responde `404 VIDEO_NOT_FOUND`, inclusive valores com mais de 11 caracteres.
  - Além da tabela de testes: um caso de integração para usuário sem canal (também `VideoNotFoundException`).
  - O helper `test/support/video-test-app.ts` ganhou `createDraftVideo` e os tipos de corpo de resposta, para os E2E seguintes. O `test/videos-create.e2e-spec.ts` do SI-03.7 continua com as próprias declarações, sem alteração.
  - No cenário do thumbnail, o E2E grava o JPEG direto no bucket de teste e confere que a `thumbnail_url` devolve `200`, `Content-Type: image/jpeg` e os mesmos bytes, sem autenticação.

### SI-03.9 — Endpoints de partes do upload: assinar URLs e listar partes
- **Status:** completed
- **Tests:** 68 passing (`src/videos/videos.service.spec.ts` — 47, sendo 18 novos; `src/videos/videos.service.integration-spec.ts` — 14, sendo 3 novos; `test/videos-upload-parts.e2e-spec.ts` — 7). Também passam `test/videos-create.e2e-spec.ts` (7) e `test/videos-get.e2e-spec.ts` (4), que usam o helper de E2E alterado
- **Observations:**
  - `expires_at` é o menor `expiresAt` entre as URLs assinadas: cada URL é assinada em separado pelo `StorageService`, e a primeira a vencer limita todas.
  - As partes saem na ordem em que foram pedidas. O `etag` da listagem é repassado como o storage devolve, entre aspas, igual ao header `ETag` do envio.
  - O limite de 160 números por requisição ficou em `MAX_PART_NUMBERS_PER_REQUEST` (`src/videos/videos.constants.ts`); é um valor fixo do contrato, não deriva do tamanho de parte configurado.
  - Um rascunho sem `upload_id` é tratado como upload fora de andamento (`409 UPLOAD_NOT_IN_PROGRESS`).
  - **Lacuna do plano, não tratada:** se o storage já descartou o multipart upload de um rascunho (limpeza de uploads abandonados após 7 dias), `GET .../upload/parts` falha com `StorageUploadNotFoundError`, que hoje vira `500`; as URLs assinadas continuam sendo emitidas e o `PUT` falha no storage. O catálogo de erros não prevê esse caso.
  - **Correção posterior (2026-12-11, a pedido do usuário):** `GET .../upload/parts` passou a responder `409 UPLOAD_NOT_IN_PROGRESS` quando o storage já descartou o multipart upload; o rascunho não é alterado. O Error Catalog e o contrato da rota no plano foram atualizados, e o `openapi.json` foi regenerado. Continua sem tratamento: `POST .../upload/part-urls` ainda assina URLs para um upload descartado, e o `PUT` falha no storage.
  - Sobre o limite de requisições apontado no SI-03.7: uma chamada aceita até 160 partes, o que cobre o maior arquivo permitido, e as URLs valem `S3_UPLOAD_URL_EXPIRES_SECONDS` (3600 s por padrão). O limite global de 10 requisições por minuto por rota só atrapalharia um cliente que pedisse uma URL por chamada; nada foi alterado.
  - O helper `test/support/video-test-app.ts` passou a aceitar a troca dos limites de upload (`videos`), usada pelo E2E para configurar partes de 5 MiB como a spec pede.
  - Além da tabela de testes: os testes unitários cobrem também a ordem das partes, o `expires_at` mais cedo, a última parte válida e o vídeo de outro usuário.

### SI-03.10 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** completed
- **Tests:** 90 passing (`src/videos/videos.service.spec.ts` — 63, sendo 16 novos; `src/videos/videos.service.integration-spec.ts` — 19, sendo 5 novos; `src/videos/videos.module.spec.ts` — 1; `test/videos-upload-complete.e2e-spec.ts` — 7). Também passam os E2E `videos-upload-parts` (7), `videos-create` (7), `videos-get` (4) e `app` (1), e `video-processing.producer.integration-spec.ts` (4), que usam os helpers alterados
- **Observations:**
  - **Escolha além do plano — rascunho cujo multipart upload sumiu do storage.** O plano diz que o vídeo é relido e tratado pelo status em que estiver, mas não define o caso em que ele continua em `draft`. Ficou assim: se o objeto final já existe (uma chamada anterior concluiu no storage e parou antes de gravar o status), a chamada termina a transição para `processing` e publica o job; se não existe objeto (upload descartado), responde `422 INVALID_UPLOAD_PARTS`. Vídeo apagado nesse meio-tempo responde `404`.
  - A verificação de tamanho soma todas as partes armazenadas no multipart upload, não só as listadas no body: é o teto do objeto final.
  - As partes vão ao storage na ordem em que o cliente as mandou, sem reordenar; ordem inválida é recusada pelo storage e vira `422 INVALID_UPLOAD_PARTS`, como o contrato prevê.
  - O body não tem limite máximo de itens em `parts` (o contrato só exige ao menos 1); o limite prático é o tamanho do body aceito pelo Express.
  - Se a publicação do job falhar, a requisição falha depois de o status já estar em `processing`; repetir a chamada publica o job de novo (coberto por teste unitário e de integração). É a janela aceita pela TD-09: nada repara sozinho um vídeo em `processing` sem job.
  - No caminho do tamanho excedido, o multipart upload é abortado antes de o rascunho ser apagado. Se a remoção da linha falhar depois do abort, o rascunho fica sem upload e a próxima conclusão responde `422 INVALID_UPLOAD_PARTS`.
  - **Não verificado:** duas conclusões simultâneas de verdade para o mesmo vídeo. A atualização é condicional ao status `draft` e o caso "upload já não existe" está coberto por testes com o storage simulado e por um teste de integração que reproduz o estado deixado por uma chamada interrompida, mas nenhum teste dispara duas requisições ao mesmo tempo.
  - O caminho do tamanho excedido não tem teste de integração do service (exigiria trocar o limite do módulo); está coberto pelo E2E com banco, storage e fila reais e limite de 1 MiB.
  - Além do plano: `createTestQueueRootModule` em `src/test/queue.ts` (conexão raiz da fila para módulos de teste que não sobem o `AppModule`); o helper de E2E ganhou a fila de teste (esvaziada no `reset` e no `close`) e `uploadPart`.
  - A API agora conecta na fila `video-processing` ao subir. As suítes que sobem o `AppModule` sem trocar a configuração (`auth`, `swagger`, `app`, `openapi-export`) usam o prefixo de desenvolvimento, mas não publicam jobs.

### SI-03.11 — Endpoint DELETE /videos/:publicId/upload
- **Status:** completed
- **Tests:** 98 passing (`src/videos/videos.service.spec.ts` — 71, sendo 8 novos; `src/videos/videos.service.integration-spec.ts` — 23, sendo 4 novos; `test/videos-upload-abort.e2e-spec.ts` — 4)
- **Observations:**
  - Os dois comportamentos do storage para um upload que já não existe estão tratados como "já cancelado", como pedia a observação do SI-03.4: o MinIO responde sucesso ao abort (teste de integração com o storage real) e o AWS S3 responde `NoSuchUpload`, que o service ignora (teste unitário com o storage simulado). O caminho do AWS S3 não foi exercitado contra um servidor real.
  - **Escolha além do plano:** a remoção da linha é condicional ao status `draft`. Se o vídeo saiu de `draft` enquanto a requisição rodava (uma conclusão simultânea), nada é apagado e a resposta é `409 UPLOAD_NOT_IN_PROGRESS`.
  - **Não tratado nem verificado:** se uma conclusão monta o objeto no storage e o cancelamento apaga o rascunho antes de ela gravar o status, o objeto `{id}/original` fica órfão no bucket (a conclusão responde `404`). Nenhum teste dispara as duas requisições ao mesmo tempo, e a fase não tem limpeza de objetos órfãos.
  - Falha do storage diferente de "upload inexistente" interrompe o cancelamento e mantém o rascunho, para o cliente poder repetir.

### SI-03.12 — MediaModule: wrapper tipado de ffprobe e ffmpeg
- **Status:** completed
- **Tests:** 33 passing (`src/media/thumbnail-position.util.spec.ts` — 8; `src/media/media.module.spec.ts` — 1; `src/media/process-runner.integration-spec.ts` — 8; `src/media/ffprobe.service.integration-spec.ts` — 10; `src/media/ffmpeg.service.integration-spec.ts` — 6)
- **Observations:**
  - **Sinal que separa mídia inválida de falha transitória (pedido pela ação 3):** `ffprobe` e `ffmpeg` saem com código 1 para qualquer falha; o que distingue os casos é a mensagem no `stderr`. `InvalidMediaError` é lançado quando ela contém `Invalid data found when processing input` (texto de `AVERROR_INVALIDDATA`, conferido na tabela de erros da documentação do FFmpeg) ou `matches no streams` (entrada sem faixa de vídeo no `ffmpeg`), e também quando o `ffprobe` responde sem nenhuma faixa de vídeo. Arquivo ausente, `404`, `403` e conexão recusada continuam `ProcessFailedError`. Conferido por experimento com o FFmpeg 5.1.9 da imagem; a classificação depende do texto da mensagem, então uma troca de versão do FFmpeg precisa passar pelos testes de integração.
  - **Escolhas além do plano:** `src/media/media.constants.ts` (nomes dos binários, timeout de 60 s para o `ffprobe` e de 120 s para o `ffmpeg`, qualidade do JPEG); capa embutida em arquivo de áudio (`attached_pic`) não conta como faixa de vídeo; `bitrate` é arredondado para inteiro, porque a coluna é `integer`; o helper `src/test/media.ts` também gera um arquivo de texto com extensão `.mp4`.
  - Testes além da tabela: leitura por HTTP de um servidor local, `404`, servidor inalcançável, arquivo ausente e argumentos passados sem interpretação de shell.
  - **Não verificado:** vídeos WebM (tipo aceito no upload) — o helper só gera MP4 e nenhum teste analisa um WebM; arquivo truncado — no experimento o `ffprobe` saiu com código 0 e devolveu metadados parciais, então ele não é classificado como mídia inválida nesta etapa; os timeouts de 60 s e 120 s com os binários reais (o encerramento por timeout foi testado com um processo Node); a leitura por URL assinada do MinIO, que fica para o SI-03.13.

### SI-03.13 — Processamento do vídeo: metadados, thumbnail e status final
- **Status:** completed
- **Tests:** 41 passing (`src/videos/processing/video.processor.spec.ts` — 15; `src/videos/processing/video-processing-worker.module.spec.ts` — 1; `src/videos/processing/video-processing.service.integration-spec.ts` — 15; `src/videos/processing/video.processor.integration-spec.ts` — 6; `src/videos/processing/video-processing.producer.integration-spec.ts` — 4, já existente, rodado por dividir a fila)
- **Observations:**
  - **Evento `failed` do BullMQ (pedido pela ação 3):** conferido na documentação e no código da versão instalada (6.7.13): o worker emite `failed` a cada tentativa que falha, com `attemptsMade` já contando essa tentativa. A falha é definitiva quando o erro é `UnrecoverableError` (é também assim que a fila encerra um job que travou além do limite) ou quando `attemptsMade >= attempts`. O teste de integração com Redis real confirma 1 execução na falha permanente e 3 nas tentativas esgotadas.
  - **Escolhas além do plano:** `InvalidMediaJobError`, subclasse de `UnrecoverableError`, é o que o processor lança para mídia inválida — assim o evento `failed` distingue `INVALID_MEDIA` de um job encerrado por travamento, que vira `PROCESSING_FAILED`; as constantes `VIDEO_FAILURE_REASONS` ficaram em `video-processing.constants.ts`; `src/test/video-processing.ts` reúne o que os dois testes de integração compartilham (vídeo em `processing`, original no storage e espera por condição).
  - A leitura do original por URL assinada do MinIO, com `ffprobe` e `ffmpeg` lendo por HTTP, funcionou nos testes de integração — era a prova que a TD-13 pedia. A validade de 900 s da URL interna (observação do SI-03.10) cobre os timeouts de 60 s e 120 s das ferramentas, e cada tentativa assina uma URL nova.
  - **Simulação de storage indisponível:** nos testes do processor a URL assinada é trocada por um endereço onde nada escuta, e o `ffprobe` falha de verdade com conexão recusada. O MinIO não foi parado.
  - **Não verificado:** a espera real entre tentativas (5 s e 10 s) — os testes de integração usam as opções do job com espera de 100 ms; a recuperação de job travado e o encerramento por excesso de travamentos (só a decisão está coberta, em teste unitário); vídeos de vários GiB lidos por HTTP; vídeos WebM.
  - **Risco não tratado:** o status `error` é gravado no evento `failed`, depois de a fila já ter marcado o job como falho. Se o processo do worker cair ou o banco estiver fora nesse intervalo, o vídeo fica em `processing` sem job que o retome; a falha da gravação só vai para o log. O plano coloca a gravação nesse evento e a fase não tem rotina de reconciliação.
  - `video-processing-worker.module.spec.ts` abre conexão real com banco e Redis apesar do sufixo de teste unitário. Segue o caminho que o plano define e o padrão de `videos.module.spec.ts`; a regra de sufixos do `nestjs-project/CLAUDE.md` pediria `integration-spec`. Fora de escopo aqui.

### SI-03.14 — Entrypoint do worker e serviço no Compose
- **Status:** completed
- **Tests:** 36 passing (`src/worker.module.integration-spec.ts` — 3; `src/app.module.integration-spec.ts` — 3; rodados por dependerem do que mudou: `src/videos/videos.module.spec.ts` — 1, `src/videos/processing/video.processor.integration-spec.ts` — 6, `src/config/env.validation.integration-spec.ts` — 15, `test/app.e2e-spec.ts` — 1, `test/videos-upload-complete.e2e-spec.ts` — 7)
- **Observations:**
  - **Nest CLI (pedido pela ação 3):** a opção de arquivo de entrada é `--entryFile`, conferida na documentação. Os scripts são `nest start --entryFile worker` e `nest start --watch --entryFile worker`.
  - **Ponto comum de configuração:** `src/config/root-modules.ts` declara os três módulos de infraestrutura (`ConfigModule`, TypeORM e BullMQ) usados por `AppModule` e `WorkerModule`. `createTestQueueRootModule` passou a devolver a mesma fábrica, o que resolve a duplicação apontada no SI-03.6.
  - **Escolha além do plano — entidades no `WorkerModule`:** a conexão usa `autoLoadEntities`, então só carrega entidades registradas por algum módulo. `Video` se relaciona com `Channel`, e `Channel` com `User`; o `WorkerModule` registra as duas com `TypeOrmModule.forFeature`. Uma relação nova a partir de `User` ou `Channel` exige atualizar essa lista; o teste de integração do `WorkerModule` falha se a conexão não subir.
  - **Escolha além do plano — comando do serviço:** com `command: npm run start:worker:dev`, `docker compose stop` terminava com código `1` e o worker não recebia o sinal, porque nem o npm nem o Nest CLI em modo watch o repassam. O serviço usa um `sh` que repassa `SIGTERM` ao processo do worker, espera ele sair e termina com `0`. Também defini `stop_grace_period: 5m`, para a parada não matar um job em andamento. O código `0` vem desse `sh`; o processo Node encerra pelo próprio sinal depois de fechar o worker, que é o comportamento do `enableShutdownHooks()`.
  - **Critérios conferidos no Compose:** `video-worker` em execução e sem porta publicada; exatamente um worker conectado à fila de desenvolvimento; `docker compose stop video-worker` com código de saída `0` (em menos de 1 s, sem job em andamento).
  - **Fluxo com o worker do Compose, conferido sem o servidor HTTP:** um script temporário subiu o `AppModule` como contexto de aplicação com a configuração de desenvolvimento, criou o rascunho e concluiu o upload pelo `VideosService`. Com o worker parado, o vídeo ficou em `processing` e o job em espera; ao religar o serviço, chegou a `ready` com metadados e thumbnail; um segundo vídeo, com o worker já ligado, também. A parte enviada foi gravada pelo endpoint interno do storage, não pela URL assinada do cliente. As rotas HTTP desse fluxo estão cobertas pelos E2E, mas o servidor de desenvolvimento não foi iniciado. Os dados criados na verificação foram removidos.
  - **Não verificado:** parar o serviço com um job em andamento (a espera pelo job é comportamento documentado do `worker.close()` do BullMQ, exercitado só sem job ativo); o script `start:worker` sem watch.
  - **Risco conhecido:** API e worker em modo watch compilam para o mesmo `dist/`, e cada `nest start` apaga esse diretório ao iniciar. Rodei `nest build` com o worker em execução e ele continuou processando, mas um reinício de um processo no instante em que o outro apaga o `dist/` pode falhar até a próxima compilação.
  - O serviço `video-worker` ficou em execução no Compose depois deste SI.

### SI-03.15 — Endpoints de reprodução e download
- **Status:** completed
- **Tests:** 122 passing (`src/videos/videos.service.spec.ts` — 80, sendo 9 novos; `src/videos/videos.service.integration-spec.ts` — 32, sendo 9 novos; `test/videos-media-urls.e2e-spec.ts` — 6; `test/videos-upload-abort.e2e-spec.ts` — 4, rodado por usar o helper alterado)
- **Observations:**
  - O `Content-Type` devolvido pelo storage é o declarado no upload porque o multipart upload já é criado com ele (SI-03.7); nada precisou mudar no storage.
  - **Helper de E2E:** `createVideoTestApp` passou a aceitar a troca de configurações do storage. O cenário de expiração usa uma segunda instância da aplicação com validade de 1 s, criada no `beforeAll` junto com a principal, com a qual divide banco, buckets e segredo do JWT.
  - **Expiração no teste de integração:** a validade de 1 s é obtida alterando o objeto de configuração do storage durante a chamada, e restaurando em seguida; não há um segundo módulo.
  - Testes além da tabela: reprodução sem `Range` (arquivo inteiro, sem `Content-Disposition`), nome de arquivo com acento no `Content-Disposition`, instante de `expires_at` e vídeo de outro usuário.
  - **Não verificado:** as URLs assinadas para o endpoint público real (`S3_PUBLIC_ENDPOINT`, o `localhost` visto pelo navegador) — nos testes o endpoint público é igual ao interno; a reprodução em um navegador ou player.

### SI-03.16 — Documentação e contrato OpenAPI exportado
- **Status:** completed
- **Tests:** 19 passing (`src/openapi-export.integration-spec.ts`, sendo 10 novos)
- **Observations:**
  - `openapi.json` regenerado com as oito operações de `/videos`, todas com `access-token` e respostas de erro no envelope padrão. Uma segunda exportação em seguida não mudou o arquivo (conferido pelo hash).
  - **Teste além do pedido:** o teste de integração agora compara o `openapi.json` versionado com o que a aplicação exporta. Uma rota ou DTO alterado sem regenerar o arquivo faz esse teste falhar.
  - **Defeito herdado, não tratado:** no `openapi.json` exportado, os DTOs de request saem sem propriedades — `CreateVideoDto`, `SignUploadPartsDto` e `CompleteUploadDto`, e também os seis DTOs de request de auth, que já estavam assim. `CompletedPartDto` nem aparece. O script `openapi:export` roda com `ts-node`, sem o plugin do Swagger que infere os campos a partir do `class-validator`; a regra `nestjs-dtos.md` manda não anotar esses DTOs à mão. Os DTOs de resposta, anotados, saem completos. A correção pertence à exportação (tarefa `openapi-docs-nestjs`), não a esta fase.
  - **Não verificado:** o `api.http` não foi executado — a API de desenvolvimento não foi iniciada e a sintaxe do REST Client (corpo a partir de arquivo, referência a header de resposta) não pôde ser conferida em documentação. As rotas que ele chama estão cobertas pelos E2E. Conferi no MinIO que a conclusão aceita o ETag sem aspas, formato em que o `api.http` o envia.
  - **Não verificado:** os comandos do README não foram executados a partir de um clone novo; o diagrama Mermaid não foi renderizado depois da troca dos dois rótulos; a regra de ciclo de vida para AWS S3 não foi aplicada em um bucket real.
  - O README ganhou a seção de vídeos antes do texto padrão do Nest, que ficou como estava. O `nestjs-project/CLAUDE.md` ainda lista só `nestjs-api` e `db` em "Services"; o plano não pede essa atualização.
