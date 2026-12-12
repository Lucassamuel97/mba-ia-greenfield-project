---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-09T22:11:47-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-09T22:11:47-03:00"
  docs/project-plan.md: "2026-11-27T14:15:28-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-09T22:10:10-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-11-27T21:20:15-03:00"
  docs/decisions/technical-decisions-next-frontend-config-base.md: "2026-11-27T21:20:15-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-11-27T21:20:15-03:00"
  docs/phases/phase-02-auth/context.md: "2026-11-27T21:20:15-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-11-27T21:20:15-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-11-27T14:15:28-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar a base de backend para upload e processamento de vídeos — serviço de armazenamento de arquivos (vídeos e thumbnails), serviço de processamento em segundo plano (filas), upload de vídeos de até 10GB sem impacto na performance com pré-cadastro automático do vídeo como rascunho, processamento automático após o upload (extração de duração e metadados), geração automática de thumbnail a partir de um frame, URL única por vídeo, reprodução via streaming e download do vídeo pelo usuário.

---

## Step Implementations

### SI-03.1 — Infra: storage, Redis e FFmpeg no ambiente Docker

**Description:** Adicionar ao Compose o servidor S3 local e o Redis, instalar o FFmpeg na imagem de desenvolvimento e instalar as dependências npm da fase, para que os passos seguintes tenham a infraestrutura real disponível.

**Technical actions:**

1. Adicionar o serviço `minio` a `nestjs-project/compose.yaml` — imagem `cgr.dev/chainguard/minio` fixada por digest, comando de servidor (`server /data --console-address ":9001"`), portas `9000` (API S3) e `9001` (console), volume nomeado para os dados e credenciais root por `environment` (per `phase-03-videos/TD-01`)
2. Adicionar o serviço `redis` a `nestjs-project/compose.yaml` — imagem oficial `redis` com tag de versão fixa, porta `6379` e healthcheck `redis-cli ping`; `nestjs-api` passa a depender de `minio` e `redis` (per `phase-03-videos/TD-07`)
3. Atualizar `nestjs-project/Dockerfile.dev` — instalar o pacote `ffmpeg` da distribuição, que traz os binários `ffmpeg` e `ffprobe`; a mesma imagem serve à API e ao worker (per `phase-03-videos/TD-12`, `phase-03-videos/TD-08`)
4. Instalar as dependências de produção em `nestjs-project` — `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` (per `phase-03-videos/TD-02`); `bullmq`, `@nestjs/bullmq@^11.0.5` (linha CommonJS; a 12.x é ESM) e `ioredis`, que no `bullmq` 6 é peer opcional e precisa ser instalado explicitamente (per `phase-03-videos/TD-07`)

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose ps` mostra os serviços `minio` e `redis` em execução
- `curl -f http://localhost:9000/minio/health/live` a partir do host retorna `200`
- `docker compose exec redis redis-cli ping` retorna `PONG`
- `docker compose exec nestjs-api ffprobe -version` e `docker compose exec nestjs-api ffmpeg -version` terminam com código de saída `0`
- Depois de reconstruir a imagem e instalar as dependências, `GET /` continua retornando `200`

---

### SI-03.2 — Configuração de storage, fila e limites de upload

**Description:** Criar os namespaces de configuração `storage`, `queue` e `videos` no padrão `registerAs` da Fase 01 e estender o schema Joi, para que endpoints, credenciais e limites venham de variáveis de ambiente validadas na inicialização.

**Technical actions:**

1. Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` lendo `S3_ENDPOINT` (default `http://minio:9000`, endereço interno pelo nome do serviço no Compose) e `S3_PUBLIC_ENDPOINT` (default `http://localhost:9000`, endereço visto pelo cliente e usado só para assinar URLs) (per `phase-03-videos/TD-04`); `S3_REGION` (default `us-east-1`), `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY` (obrigatórias); `S3_BUCKET_VIDEOS` (default `streamtube-videos`) e `S3_BUCKET_THUMBNAILS` (default `streamtube-thumbnails`) (per `phase-03-videos/TD-03`); `S3_UPLOAD_URL_EXPIRES_SECONDS` (default `3600`) e `S3_DOWNLOAD_URL_EXPIRES_SECONDS` (default `900`) (per `phase-03-videos/TD-16`)
2. Criar `src/config/queue.config.ts` — `registerAs('queue', ...)` lendo `REDIS_HOST` (default `redis`), `REDIS_PORT` (default `6379`) e `QUEUE_PREFIX` (default `bull`), o prefixo de chaves que isola as filas de teste (per `phase-03-videos/TD-07`, `phase-03-videos/TD-18`)
3. Criar `src/config/videos.config.ts` — `registerAs('videos', ...)` lendo `VIDEO_MAX_SIZE_BYTES` (default `10737418240`, 10 GiB) e `VIDEO_UPLOAD_PART_SIZE_BYTES` (default `67108864`, 64 MiB; mínimo `5242880`, o menor tamanho de parte aceito pelo S3) (per `phase-03-videos/TD-06`)
4. Atualizar `src/config/env.validation.ts`, `.env.example` e o `load` do `ConfigModule.forRoot` em `AppModule` com as chaves e os namespaces novos (per `phase-01-configuracao-base/TD-02`, `phase-01-configuracao-base/TD-03`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: chaves obrigatórias, defaults e limite mínimo do tamanho de parte | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Iniciar a aplicação sem `S3_ACCESS_KEY_ID` ou sem `S3_SECRET_ACCESS_KEY` causa erro de validação Joi no bootstrap e a aplicação não sobe
- Com apenas as chaves obrigatórias definidas, a configuração resolve os defaults: endpoint interno `http://minio:9000`, tamanho de parte `67108864` e tamanho máximo `10737418240`
- `VIDEO_UPLOAD_PART_SIZE_BYTES` abaixo de `5242880` causa erro de validação no bootstrap
- `.env.example` lista todas as chaves novas com valores compatíveis com o Compose

---

### SI-03.3 — StorageModule: clientes S3 e bootstrap dos buckets

**Description:** Criar o módulo de storage com os dois clientes S3 (interno e público) e o bootstrap idempotente dos buckets, deixando o servidor de storage pronto para uploads assinados e thumbnails públicos.

**Technical actions:**

1. Criar `src/storage/storage.constants.ts` — tokens de injeção `S3_INTERNAL_CLIENT` e `S3_PUBLIC_CLIENT` e os helpers de chave `originalObjectKey(videoId)` e `thumbnailObjectKey(videoId)`, conforme `### Data Model` → Object Storage Layout (per `phase-03-videos/TD-03`)
2. Criar `src/storage/storage.module.ts` — providers dos dois `S3Client` construídos a partir de `storageConfig`: o interno usa `S3_ENDPOINT` e o público usa `S3_PUBLIC_ENDPOINT`; ambos com `forcePathStyle: true` e `requestChecksumCalculation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-04`)
3. Criar `src/storage/storage-bootstrap.service.ts` — em `OnApplicationBootstrap`, cria os dois buckets se não existirem e aplica a política de leitura pública ao bucket de thumbnails; repetir a execução não altera nada. A aplicação não envia regra de ciclo de vida: o MinIO não suporta `AbortIncompleteMultipartUpload`, e as partes de uploads abandonados são descartadas pela limpeza nativa do servidor, configurada em 7 dias com `MINIO_API_STALE_UPLOADS_EXPIRY` no serviço `minio` do `compose.yaml` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-05`, revisão de 2026-12-09)
4. Configurar CORS no servidor de storage para uploads feitos pelo navegador, expondo o header `ETag`; confirmar na documentação do MinIO se a configuração é por bucket ou global do servidor e aplicá-la no lugar correspondente, bootstrap ou `compose.yaml` (per `phase-03-videos/TD-05`)
5. Criar `src/test/storage.ts` — helper de testes que monta a configuração de storage com buckets dedicados e com o endpoint público igual ao interno, e que esvazia e remove esses buckets ao fim de cada suíte (per `phase-03-videos/TD-18`, `phase-03-videos/TD-04`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |
| `StorageBootstrapService` | Integration: servidor de storage real — buckets, política pública, CORS e idempotência | `src/storage/storage-bootstrap.service.integration-spec.ts` |

**Dependencies:** SI-03.1 — servidor de storage no Compose e pacotes do AWS SDK; SI-03.2 — namespace `storage`

**Acceptance criteria:**

- Depois do bootstrap os dois buckets existem no storage, e executar o bootstrap de novo termina sem erro e sem alterar os buckets
- Um objeto gravado no bucket de thumbnails é lido por `GET` anônimo com `200`; um objeto gravado no bucket de vídeos responde `403` ao `GET` anônimo
- O serviço `minio` do Compose define `MINIO_API_STALE_UPLOADS_EXPIRY=168h`, e o servidor inicia sem erro com essa configuração
- Uma requisição ao storage com header `Origin` recebe os headers de CORS que liberam a origem e expõem `ETag`

---

### SI-03.4 — StorageService: multipart, objetos e URLs assinadas

**Description:** Implementar o serviço que concentra todas as operações de storage usadas pela API e pelo worker — multipart upload, leitura e escrita de objetos e assinatura de URLs — sendo o único ponto que escolhe com qual cliente assinar.

**Technical actions:**

1. Criar `src/storage/storage.service.ts` com as operações de multipart no bucket de vídeos pelo cliente interno — `createMultipartUpload(key, contentType)`, `listParts(key, uploadId)` com paginação, `completeMultipartUpload(key, uploadId, parts)` e `abortMultipartUpload(key, uploadId)` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-02`)
2. Adicionar a assinatura de URLs — `presignUploadPart(key, uploadId, partNumber)` sempre com o cliente público, e `presignDownload(key, options)` com `audience: 'client' | 'internal'` e nome de arquivo opcional para `Content-Disposition: attachment` via `ResponseContentDisposition`; o serviço é o único lugar que decide o cliente de assinatura (per `phase-03-videos/TD-04`, `phase-03-videos/TD-13`, `phase-03-videos/TD-16`)
3. Adicionar as operações de objeto — `getObjectSize(key)` e `objectExists(key)` por `HeadObject`, `putThumbnail(key, body)` no bucket de thumbnails com `Content-Type: image/jpeg`, `deleteObject(bucket, key)` e `thumbnailPublicUrl(key)`, que compõe a URL estável a partir do endpoint público (per `phase-03-videos/TD-03`)
4. Criar `src/storage/storage.errors.ts` — erros tipados `StorageInvalidPartsError` (o storage rejeitou a lista de partes) e `StorageUploadNotFoundError` (multipart upload inexistente), traduzidos a partir dos códigos de erro do S3, para que o `VideosService` os converta em exceções de domínio

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: servidor de storage real — multipart completo por URLs assinadas, listagem de partes, abort, `Range` com `206`, `Content-Disposition` e host da URL por audiência | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.3 — clientes S3 e buckets

**Acceptance criteria:**

- Um multipart upload de duas partes enviadas por `PUT` às URLs assinadas e depois concluído resulta em um objeto cujo tamanho é a soma das partes
- Antes da conclusão, a listagem de partes devolve número, tamanho e `etag` de cada parte enviada; depois de um abort o objeto não existe e não restam partes
- `GET` na URL assinada com `Range: bytes=0-99` retorna `206` com 100 bytes
- `GET` na URL assinada com nome de arquivo para download retorna o header `Content-Disposition: attachment` com esse nome
- A URL assinada para o cliente usa o host de `S3_PUBLIC_ENDPOINT`, e a URL assinada para uso interno usa o host de `S3_ENDPOINT`
- Concluir um multipart upload com um `etag` que não corresponde à parte armazenada falha com `StorageInvalidPartsError`

---

### SI-03.5 — Entidade Video e migration

**Description:** Criar a entidade `Video` com sua migration e o `VideosModule` que a registra, estabelecendo o modelo de dados sobre o qual os endpoints e o worker operam.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — entidade `Video` na tabela `videos` com as colunas, constraints e índices de `### Data Model` → Video, o enum `VideoStatus` e o transformer que expõe as colunas `bigint` como `number` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-15`, `phase-03-videos/TD-12`)
2. Atualizar `src/channels/entities/channel.entity.ts` — adicionar o lado inverso `videos` (`@OneToMany`) da relação com `Video`
3. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e registrar `VideosModule` em `AppModule`
4. Gerar a migration pela CLI do TypeORM (`npm run migration:generate`) em `src/database/migrations/` — tabela `videos`, tipo enum do status, unique em `public_id`, índice e FK em `channel_id`; o `down()` remove a tabela e depois o tipo enum
5. Atualizar `src/test/create-test-data-source.ts` (`cleanAllTables` apaga `videos` antes de `channels`) e `src/database/migrations.integration-spec.ts` (inclui a migration nova e remove o tipo enum de `videos` pelo nome, sem `CASCADE`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints, defaults e mapeamento de `bigint` | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: `up` e `down` da migration de `videos` | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Inserir um `Video` apenas com os campos obrigatórios persiste `status = 'draft'`, deixa nulos os metadados, `thumbnail_key` e `failure_reason`, e preenche `created_at` e `updated_at`
- Inserir dois vídeos com o mesmo `public_id` falha com violação de unicidade
- Inserir um vídeo com `channel_id` inexistente falha com violação de chave estrangeira
- Um vídeo salvo com `size_bytes = 10737418240` é lido de volta com o mesmo valor numérico
- Executar as migrations em um banco vazio cria a tabela `videos`; reverter a última migration remove a tabela e o tipo enum do status

---

### SI-03.6 — Fila de processamento: conexão BullMQ e produtor

**Description:** Conectar a API ao Redis pelo BullMQ e criar o produtor que publica o job de processamento, sem registrar nenhum consumidor no processo da API.

**Technical actions:**

1. Registrar `BullModule.forRootAsync` em `AppModule` — conexão (`host`, `port`) e `prefix` vindos de `queueConfig` (per `phase-03-videos/TD-07`)
2. Criar `src/videos/processing/video-processing.constants.ts` — nome da fila `video-processing`, nome do job `process-video`, as opções de job de `### Events/Messages` → Job options e o tipo `ProcessVideoJobData` com `videoId` (per `phase-03-videos/TD-11`)
3. Criar `src/videos/processing/video-processing-queue.module.ts` — `BullModule.registerQueue` da fila `video-processing`; provê e exporta `VideoProcessingProducer`; não declara nenhum processor (per `phase-03-videos/TD-08`)
4. Criar `src/videos/processing/video-processing.producer.ts` — `enqueue(videoId)` adiciona o job `process-video` com payload `{ videoId }`, `jobId` igual ao `id` do vídeo e as opções das constantes (per `phase-03-videos/TD-09`)
5. Criar `src/test/queue.ts` — helper de testes que monta a configuração de fila com um prefixo dedicado e esvazia a fila ao fim de cada suíte (per `phase-03-videos/TD-18`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProducer` e `VideoProcessingQueueModule` | Integration: Redis real — compilação do módulo, job gravado com id, payload e opções, e deduplicação por `jobId` | `src/videos/processing/video-processing.producer.integration-spec.ts` |

**Dependencies:** SI-03.1 — Redis no Compose e pacotes do BullMQ; SI-03.2 — namespace `queue`

**Acceptance criteria:**

- `enqueue(videoId)` cria na fila `video-processing` um job `process-video` com id igual ao `videoId`, payload `{ videoId }`, 3 tentativas e backoff exponencial de 5000 ms
- Chamar `enqueue` duas vezes com o mesmo `videoId` enquanto o job existe deixa um único job na fila
- Com apenas a API em execução, a fila `video-processing` não tem nenhum worker conectado
- A API inicia normalmente com o Redis disponível, e `GET /` continua retornando `200`

---

### SI-03.7 — Endpoint POST /videos

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated — qualquer usuário autenticado, sempre no próprio canal

**Description:** Entregar a criação do rascunho do vídeo com o início do multipart upload, primeiro passo do fluxo de upload, conforme `### API Contracts` → `POST /videos`.

**Technical actions:**

1. Criar `src/videos/dto/create-video.dto.ts` (`filename`, `content_type`, `size_bytes`, conforme `#### Validation Rules — Upload`) e `src/videos/dto/video-response.dto.ts` — representação do vídeo com os campos da resposta 201, sem `id` nem `channel_id`; `size_bytes` devolve o tamanho real quando existe e o declarado enquanto `draft`; `thumbnail_url` vem de `StorageService.thumbnailPublicUrl`; inclui a variante de criação com o objeto `upload` (per `phase-02-auth/TD-06`)
2. Criar `src/videos/public-id.util.ts` — `generatePublicId()` devolve 11 caracteres URL-safe a partir de 8 bytes aleatórios de `node:crypto` em `base64url` (per `phase-03-videos/TD-15`)
3. Adicionar `UnsupportedVideoTypeException` e `VideoTooLargeException` em `src/common/exceptions/domain.exception.ts`, conforme `### Error Catalog` (per `phase-02-auth/TD-07`), e `ChannelsService.findByUserId(userId)`, exportado por `ChannelsModule`, para que a busca de canal continue no módulo dono da entidade
4. Criar `src/videos/videos.service.ts` com `create(userId, dto)` — valida tipo e tamanho contra `videosConfig` (per `phase-03-videos/TD-06`); deriva `title` de `filename` sem a extensão (o nome inteiro quando não há extensão); gera o `id` com `randomUUID`, inicia o multipart upload na chave `originalObjectKey(id)` e insere o rascunho com `upload_id` (per `phase-03-videos/TD-05`); em colisão de `public_id` tenta de novo com outro identificador, cada tentativa em um SAVEPOINT (per `phase-03-videos/TD-15`); se a inserção falhar em definitivo, aborta o multipart upload
5. Criar `src/videos/videos.controller.ts` com `POST /videos` — `@ApiTags`, `@ApiBearerAuth('access-token')`, `@ApiOperation`, `@ApiResponse` com `ApiErrorEnvelope` (per `openapi-docs-nestjs/TD-01`) — e registrar controller, service, `StorageModule` e `ChannelsModule` em `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: tamanho e alfabeto | `src/videos/public-id.util.spec.ts` |
| `VideosService.create` | Unit: tipo, tamanho, título, colisão de `public_id` e compensação (storage e repositório simulados) | `src/videos/videos.service.spec.ts` |
| `VideosService.create` | Integration: banco e storage reais — rascunho persistido e multipart iniciado | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: busca por usuário | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation | `src/videos/videos.module.spec.ts` |

Os cenários E2E deste endpoint ficam na spec gerada por `/plan-test-specs`.

**Dependencies:** SI-03.2 — limites de upload; SI-03.4 — `StorageService`; SI-03.5 — entidade `Video`

**Acceptance criteria:**

- `POST /videos` com `{ filename: "Minha Aula.mp4", content_type: "video/mp4", size_bytes: 150000000 }` retorna `201` com `status: "draft"`, `title: "Minha Aula"`, `original_filename: "Minha Aula.mp4"`, `public_id` de 11 caracteres URL-safe, `upload.part_size_bytes: 67108864` e `upload.part_count: 3`
- A resposta não contém o `id` interno nem `channel_id`, e o vídeo criado pertence ao canal do usuário autenticado
- Depois da criação existe no storage um multipart upload em andamento para o vídeo, ainda sem partes
- `POST /videos` com `content_type: "video/quicktime"` retorna `422` com `error: "UNSUPPORTED_VIDEO_TYPE"` e nenhum rascunho é criado
- `POST /videos` com `size_bytes: 10737418241` retorna `422` com `error: "VIDEO_TOO_LARGE"` e nenhum rascunho é criado
- `POST /videos` sem `filename` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` sem access token retorna `401`
- Dois vídeos criados pelo mesmo usuário recebem valores de `public_id` diferentes

---

### SI-03.8 — Endpoint GET /videos/:publicId

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Owner — dono do canal do vídeo; os demais recebem `404`

**Description:** Entregar a consulta do estado do vídeo pelo dono e a busca com verificação de posse que todos os outros endpoints de `/videos/:publicId` reutilizam, conforme `### API Contracts` → `GET /videos/:publicId`.

**Technical actions:**

1. Adicionar `VideoNotFoundException` em `src/common/exceptions/domain.exception.ts`, conforme `### Error Catalog` (per `phase-02-auth/TD-07`)
2. Adicionar `VideosService.findOwnedByPublicId(userId, publicId)` — uma única consulta por `public_id` com join no canal filtrando pelo usuário; lança `VideoNotFoundException` tanto para vídeo inexistente quanto para vídeo de outro canal, conforme `### Authorization Matrix` (per `phase-03-videos/TD-17`, `phase-03-videos/TD-15`)
3. Adicionar `VideosService.getVideo(userId, publicId)` — devolve a representação de `video-response.dto.ts`
4. Adicionar `GET /videos/:publicId` ao `VideosController` com os decorators de OpenAPI (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.findOwnedByPublicId` | Integration: banco real — dono, outro usuário e `public_id` inexistente | `src/videos/videos.service.integration-spec.ts` |

Os cenários E2E deste endpoint ficam na spec gerada por `/plan-test-specs`.

**Dependencies:** SI-03.7 — `VideosService`, `VideosController` e representação do vídeo

**Acceptance criteria:**

- `GET /videos/:publicId` feito pelo dono de um rascunho retorna `200` com `status: "draft"`, os oito campos de metadados nulos, `thumbnail_url: null` e `failure_reason: null`
- `GET /videos/:publicId` feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `GET /videos/:publicId` com um `public_id` que não existe retorna `404` com o mesmo corpo devolvido para o vídeo de outro usuário
- `GET /videos/:publicId` sem access token retorna `401`
- Para um vídeo com thumbnail gravado, `thumbnail_url` é uma URL do bucket de thumbnails que responde `200` a um `GET` sem autenticação

---

### SI-03.9 — Endpoints de partes do upload: assinar URLs e listar partes

**Route:** POST /videos/:publicId/upload/part-urls, GET /videos/:publicId/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts.plan.md`
**Authorization:** Owner — dono do canal do vídeo; os demais recebem `404`

**Description:** Entregar a assinatura das URLs de envio das partes e a listagem das partes já armazenadas, que juntas permitem ao cliente enviar o arquivo direto ao storage e retomar um upload interrompido, conforme `### API Contracts`.

**Technical actions:**

1. Criar `src/videos/dto/sign-upload-parts.dto.ts` (`part_numbers`, conforme `#### Validation Rules — Upload`), `src/videos/dto/upload-part-urls-response.dto.ts` e `src/videos/dto/upload-parts-response.dto.ts` (per `phase-02-auth/TD-06`)
2. Adicionar `UploadNotInProgressException` e `InvalidUploadPartsException` em `src/common/exceptions/domain.exception.ts`, conforme `### Error Catalog` (per `phase-02-auth/TD-07`)
3. Adicionar `VideosService.signUploadParts(userId, publicId, partNumbers)` — exige `status = 'draft'`; calcula `part_count` como `ceil(declared_size_bytes / part_size_bytes)` e rejeita números fora de 1 a `part_count`; assina cada parte com `StorageService.presignUploadPart` e devolve `expires_at` a partir de `S3_UPLOAD_URL_EXPIRES_SECONDS` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-04`, `phase-03-videos/TD-06`)
4. Adicionar `VideosService.listUploadedParts(userId, publicId)` — exige `status = 'draft'` e devolve as partes de `StorageService.listParts` com `part_size_bytes` e `part_count` (per `phase-03-videos/TD-05`)
5. Adicionar as duas rotas ao `VideosController` com os decorators de OpenAPI; `POST .../part-urls` responde `200` (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.signUploadParts` e `listUploadedParts` | Unit: status diferente de `draft` e número de parte fora do intervalo (storage simulado) | `src/videos/videos.service.spec.ts` |
| `VideosService.signUploadParts` e `listUploadedParts` | Integration: storage real — a URL assinada aceita o `PUT` e a listagem reflete a parte enviada | `src/videos/videos.service.integration-spec.ts` |

Os cenários E2E destes endpoints ficam na spec gerada por `/plan-test-specs`.

**Dependencies:** SI-03.8 — busca com verificação de posse

**Acceptance criteria:**

- `POST /videos/:publicId/upload/part-urls` com `{ part_numbers: [1, 2] }` em um rascunho retorna `200` com duas entradas em `parts` e `expires_at` no futuro
- Um `PUT` com os bytes da parte em uma URL devolvida retorna `200` do storage com o header `ETag`
- `POST /videos/:publicId/upload/part-urls` com um número de parte maior que `part_count` retorna `422` com `error: "INVALID_UPLOAD_PARTS"`
- `POST /videos/:publicId/upload/part-urls` com `part_numbers: []` ou com números repetidos retorna `400` com `error: "VALIDATION_ERROR"`
- `GET /videos/:publicId/upload/parts` antes de qualquer envio retorna `200` com `parts: []`, `part_size_bytes` e `part_count`; depois do envio da parte 1, `parts` traz uma entrada com `part_number: 1`, o tamanho enviado e o `etag`
- As duas rotas retornam `409` com `error: "UPLOAD_NOT_IN_PROGRESS"` quando o vídeo não está em `draft`
- As duas rotas retornam `404` com `error: "VIDEO_NOT_FOUND"` para quem não é o dono e `401` sem access token

---

### SI-03.10 — Endpoint POST /videos/:publicId/upload/complete

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner — dono do canal do vídeo; os demais recebem `404`

**Description:** Entregar a conclusão do upload: verificar o tamanho real, fechar o multipart upload, levar o vídeo a `processing` e enfileirar o processamento de forma segura para repetição, conforme `### API Contracts` → `POST /videos/:publicId/upload/complete`.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` — `parts` com itens aninhados validados (`part_number`, `etag`), conforme `#### Validation Rules — Upload` (per `phase-02-auth/TD-06`)
2. Adicionar `VideosService.completeUpload(userId, publicId, parts)` para o vídeo em `draft` — soma o tamanho das partes armazenadas e, se passar de `VIDEO_MAX_SIZE_BYTES`, aborta o multipart upload, apaga o rascunho e lança `VideoTooLargeException` (per `phase-03-videos/TD-06`); senão conclui o multipart upload, convertendo `StorageInvalidPartsError` em `InvalidUploadPartsException`, e grava `size_bytes` com o tamanho lido do objeto (per `phase-03-videos/TD-05`, `phase-03-videos/TD-12`)
3. Fazer a transição `draft → processing` com uma atualização condicional ao status atual, limpando `upload_id`, e só depois chamar `VideoProcessingProducer.enqueue(video.id)` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-09`)
4. Tratar a repetição da chamada — vídeo em `processing` readiciona o job e devolve o estado atual; vídeo em `ready` ou `error` apenas devolve o estado atual; se o storage informar que o multipart upload não existe mais, o vídeo é relido e tratado pelo status em que estiver (per `phase-03-videos/TD-09`)
5. Adicionar a rota ao `VideosController` com resposta `200` e os decorators de OpenAPI (per `openapi-docs-nestjs/TD-01`) e importar `VideoProcessingQueueModule` em `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit: tamanho excedido, partes inválidas, repetição em `processing`, `ready` e `error` (storage e produtor simulados) | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration: banco, storage e Redis reais — objeto concluído, `size_bytes` gravado e job na fila | `src/videos/videos.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation com o módulo da fila | `src/videos/videos.module.spec.ts` |

Os cenários E2E deste endpoint ficam na spec gerada por `/plan-test-specs`.

**Dependencies:** SI-03.6 — `VideoProcessingProducer`; SI-03.9 — envio das partes e exceções de upload

**Acceptance criteria:**

- `POST /videos/:publicId/upload/complete` com a lista correta de partes retorna `200` com `status: "processing"` e `size_bytes` igual ao tamanho real do objeto armazenado
- Depois da conclusão, a fila `video-processing` tem um job `process-video` cujo id é o `id` interno do vídeo
- Repetir a chamada enquanto o vídeo está em `processing` retorna `200` com o estado atual e a fila continua com um único job para o vídeo
- Com um `etag` que não corresponde à parte armazenada, a chamada retorna `422` com `error: "INVALID_UPLOAD_PARTS"` e o vídeo continua em `draft`
- Quando o tamanho armazenado excede o limite configurado, a chamada retorna `422` com `error: "VIDEO_TOO_LARGE"`; depois disso `GET /videos/:publicId` retorna `404` e não restam partes nem objeto no storage
- `POST /videos/:publicId/upload/complete` com `parts: []` retorna `400` com `error: "VALIDATION_ERROR"`
- A rota retorna `404` com `error: "VIDEO_NOT_FOUND"` para quem não é o dono e `401` sem access token

---

### SI-03.11 — Endpoint DELETE /videos/:publicId/upload

**Route:** DELETE /videos/:publicId/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-abort.plan.md`
**Authorization:** Owner — dono do canal do vídeo; os demais recebem `404`

**Description:** Entregar o cancelamento de um upload em andamento, que descarta as partes já enviadas e apaga o rascunho, conforme `### API Contracts` → `DELETE /videos/:publicId/upload`.

**Technical actions:**

1. Adicionar `VideosService.abortUpload(userId, publicId)` — exige `status = 'draft'`; aborta o multipart upload no storage, tolerando o caso em que ele já não existe, e apaga a linha do vídeo (per `phase-03-videos/TD-05`)
2. Adicionar a rota ao `VideosController` com resposta `204` sem corpo e os decorators de OpenAPI (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.abortUpload` | Unit: status diferente de `draft` e multipart upload já inexistente (storage simulado) | `src/videos/videos.service.spec.ts` |
| `VideosService.abortUpload` | Integration: banco e storage reais — partes descartadas e rascunho apagado | `src/videos/videos.service.integration-spec.ts` |

Os cenários E2E deste endpoint ficam na spec gerada por `/plan-test-specs`.

**Dependencies:** SI-03.9 — envio das partes e `UploadNotInProgressException`

**Acceptance criteria:**

- `DELETE /videos/:publicId/upload` em um rascunho retorna `204` sem corpo, e em seguida `GET /videos/:publicId` retorna `404` com `error: "VIDEO_NOT_FOUND"`
- As partes enviadas antes do cancelamento deixam de existir no storage, e não resta multipart upload em andamento para o vídeo
- `DELETE /videos/:publicId/upload` em um vídeo em `processing`, `ready` ou `error` retorna `409` com `error: "UPLOAD_NOT_IN_PROGRESS"` e o vídeo permanece inalterado
- A rota retorna `404` com `error: "VIDEO_NOT_FOUND"` para quem não é o dono, sem apagar o vídeo, e `401` sem access token

---

### SI-03.12 — MediaModule: wrapper tipado de ffprobe e ffmpeg

**Description:** Criar o módulo que encapsula os binários `ffprobe` e `ffmpeg` atrás de uma interface tipada — extração de metadados e de um frame —, isolando o worker dos detalhes de linha de comando e da classificação de falhas.

**Technical actions:**

1. Criar `src/media/process-runner.ts` — `runProcess(command, args, { timeoutMs })` sobre `child_process.spawn` sem shell; coleta `stdout` e `stderr`, encerra o processo no timeout e rejeita com `ProcessFailedError` (código de saída e final do `stderr`) (per `phase-03-videos/TD-12`)
2. Criar `src/media/ffprobe.service.ts` — `probe(input)` aceita caminho local ou URL HTTP, executa o `ffprobe` com saída JSON de formato e streams e devolve `MediaMetadata` (`durationSeconds`, `width`, `height`, `videoCodec`, `audioCodec`, `containerFormat`, `bitrate`, `frameRate`), com campos nulos quando o arquivo não os informa (per `phase-03-videos/TD-12`, revisão de 2026-12-01)
3. Criar `src/media/media.errors.ts` — `InvalidMediaError` para entrada que não é mídia legível ou não tem stream de vídeo (falha permanente); falhas de E/S, rede e timeout continuam `ProcessFailedError` (falha transitória); confirmar na documentação do FFmpeg o sinal de erro que separa os dois casos (per `phase-03-videos/TD-11`)
4. Criar `src/media/ffmpeg.service.ts` — `extractFrame(input, atSeconds)` devolve um frame JPEG em `Buffer`; e `src/media/thumbnail-position.util.ts` — `thumbnailTimestamp(durationSeconds)` devolve 10% da duração ou, sem duração, 1 segundo; quando a extração no instante fixo não produz frame, `extractFrame` recua para o primeiro frame (per `phase-03-videos/TD-14`)
5. Criar `src/media/media.module.ts`, exportando `FfprobeService` e `FfmpegService`, e `src/test/media.ts` — helper que gera vídeos mínimos em tempo de teste com a fonte de teste do FFmpeg: MP4 com áudio, MP4 sem áudio e arquivo só de áudio (per `phase-03-videos/TD-18`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `runProcess` | Integration: processo real — saída, código de erro e timeout | `src/media/process-runner.integration-spec.ts` |
| `FfprobeService` | Integration: binário real — metadados, arquivo sem áudio e mídia inválida | `src/media/ffprobe.service.integration-spec.ts` |
| `FfmpegService` | Integration: binário real — frame JPEG e recuo para o primeiro frame | `src/media/ffmpeg.service.integration-spec.ts` |
| `thumbnailTimestamp` | Unit: duração conhecida e desconhecida | `src/media/thumbnail-position.util.spec.ts` |
| `MediaModule` | Unit: compilation | `src/media/media.module.spec.ts` |

**Dependencies:** SI-03.1 — binários do FFmpeg na imagem

**Acceptance criteria:**

- Analisar um MP4 gerado com 2 segundos, 320×240, 25 quadros por segundo, vídeo H.264 e áudio AAC devolve duração próxima de 2 segundos, `width: 320`, `height: 240`, `videoCodec: "h264"`, `audioCodec: "aac"`, `frameRate: 25`, `bitrate` maior que zero e `containerFormat` contendo `mp4`
- Analisar um vídeo sem faixa de áudio devolve `audioCodec` nulo e os demais campos preenchidos
- Analisar um arquivo de texto ou um arquivo só de áudio falha com `InvalidMediaError`
- Extrair o frame de um instante dentro da duração devolve uma imagem JPEG válida
- Pedir o frame no instante de 1 segundo de um vídeo com menos de 1 segundo devolve o primeiro frame, sem erro
- `thumbnailTimestamp` devolve `10` para uma duração de 100 segundos e `1` quando a duração é desconhecida
- Um comando que passa do timeout é encerrado e falha com `ProcessFailedError`, sem deixar o processo em execução

---

### SI-03.13 — Processamento do vídeo: metadados, thumbnail e status final

**Description:** Implementar o consumidor do job `process-video`, que extrai os metadados, gera o thumbnail e leva o vídeo a `ready` ou a `error` com o motivo da falha, conforme `### Events/Messages`.

**Technical actions:**

1. Criar `src/videos/processing/video-processing.service.ts` com `process(videoId)` — termina sem efeito se o vídeo não existe ou não está em `processing`; assina a URL de leitura do original com `audience: 'internal'` (per `phase-03-videos/TD-13`); chama `FfprobeService.probe`, calcula o instante com `thumbnailTimestamp`, extrai o frame e grava o thumbnail em `thumbnailObjectKey(id)` (per `phase-03-videos/TD-14`, `phase-03-videos/TD-03`); persiste metadados, `thumbnail_key` e `status = 'ready'` em uma atualização condicional a `status = 'processing'` (per `phase-03-videos/TD-12`, `phase-03-videos/TD-10`)
2. Criar `src/videos/processing/video.processor.ts` — `@Processor` da fila `video-processing` estendendo `WorkerHost`; `process(job)` delega ao serviço e converte `InvalidMediaError` em `UnrecoverableError`, para que a falha permanente não gere novas tentativas (per `phase-03-videos/TD-11`)
3. Tratar a falha definitiva no evento `failed` do worker — quando o erro é irrecuperável, as tentativas se esgotaram ou a fila encerrou o job por exceder o limite de travamentos, `VideoProcessingService.markFailed(videoId, reason)` grava `status = 'error'` e `failure_reason` (`INVALID_MEDIA` ou `PROCESSING_FAILED`), também condicional a `status = 'processing'`; confirmar na documentação do BullMQ se o evento dispara a cada tentativa e como identificar a última (per `phase-03-videos/TD-11`)
4. Manter a recuperação de jobs travados com os valores padrão da fila, sem ajuste de `stalledInterval` nem de `maxStalledCount` (per `phase-03-videos/TD-11`)
5. Criar `src/videos/processing/video-processing-worker.module.ts` — registra a fila e provê `VideoProcessingService` e `VideoProcessor`, importando `TypeOrmModule.forFeature([Video])`, `StorageModule` e `MediaModule`; este módulo não é importado por `AppModule` (per `phase-03-videos/TD-08`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Integration: banco, storage e FFmpeg reais — vídeo válido, vídeo sem áudio, arquivo inválido e vídeo fora de `processing` | `src/videos/processing/video-processing.service.integration-spec.ts` |
| `VideoProcessor` | Unit: conversão de `InvalidMediaError` e decisão de falha definitiva (serviço simulado) | `src/videos/processing/video.processor.spec.ts` |
| `VideoProcessor` | Integration: Redis real — job até `ready`, falha permanente sem nova tentativa, tentativas esgotadas e sucesso na segunda tentativa | `src/videos/processing/video.processor.integration-spec.ts` |
| `VideoProcessingWorkerModule` | Unit: compilation | `src/videos/processing/video-processing-worker.module.spec.ts` |

**Dependencies:** SI-03.4 — `StorageService`; SI-03.5 — entidade `Video`; SI-03.6 — fila e constantes do job; SI-03.12 — `MediaModule`

**Acceptance criteria:**

- Processar um vídeo em `processing` cujo original é um MP4 válido deixa o vídeo em `ready` com `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `container_format`, `bitrate` e `frame_rate` preenchidos e `failure_reason` nulo
- Depois do processamento existe no bucket de thumbnails um objeto JPEG na chave do vídeo, legível por `GET` sem autenticação
- Processar um vídeo sem faixa de áudio deixa o vídeo em `ready` com `audio_codec` nulo
- Quando o objeto armazenado não é um vídeo, o job falha na primeira tentativa, não é repetido e permanece na lista de jobs que falharam; o vídeo fica em `error` com `failure_reason: "INVALID_MEDIA"`
- Quando o storage fica indisponível em todas as tentativas, o job é executado 3 vezes e o vídeo fica em `error` com `failure_reason: "PROCESSING_FAILED"`
- Quando a primeira tentativa falha por indisponibilidade e a segunda funciona, o vídeo termina em `ready`
- Um job para um vídeo que já está em `ready` termina com sucesso sem alterar o vídeo nem regravar o thumbnail

---

### SI-03.14 — Entrypoint do worker e serviço no Compose

**Description:** Criar o segundo entrypoint do projeto, que sobe apenas o contexto de aplicação do worker, e o serviço correspondente no Compose, para que o processamento rode em um processo separado da API.

**Technical actions:**

1. Criar `src/worker.module.ts` — módulo raiz do worker com `ConfigModule.forRoot` (mesmos namespaces e schema Joi da API), a conexão TypeORM, `BullModule.forRootAsync` e `VideoProcessingWorkerModule`; as fábricas de configuração hoje declaradas em `AppModule` passam a um ponto comum usado pelos dois módulos raiz, sem mudar o comportamento da API (per `phase-03-videos/TD-08`, `phase-01-configuracao-base/TD-01`)
2. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()`, sem servidor HTTP; no encerramento o worker termina o job em andamento antes de sair (per `phase-03-videos/TD-08`)
3. Adicionar a `package.json` os scripts `start:worker` e `start:worker:dev`, que iniciam o entrypoint do worker pelo Nest CLI; confirmar na documentação do Nest CLI a opção de arquivo de entrada
4. Adicionar o serviço `video-worker` a `nestjs-project/compose.yaml` — mesma imagem, mesmo volume e mesmas variáveis de `nestjs-api`, comando que inicia o worker em modo watch, sem porta publicada, dependente de `db`, `redis` e `minio` (per `phase-03-videos/TD-08`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Integration: serviços reais — o contexto sobe, registra um worker na fila `video-processing` e encerra sem pendências | `src/worker.module.integration-spec.ts` |
| `AppModule` | Integration: o grafo da API não contém `VideoProcessor` | `src/app.module.integration-spec.ts` |

**Dependencies:** SI-03.13 — `VideoProcessingWorkerModule`

**Acceptance criteria:**

- `docker compose ps` mostra o serviço `video-worker` em execução, sem porta publicada
- Com a API e o worker em execução, um vídeo cujo upload é concluído pela API chega a `status: "ready"` em `GET /videos/:publicId` sem intervenção manual
- Com o `video-worker` parado, `POST /videos/:publicId/upload/complete` continua retornando `200` e o vídeo permanece em `processing`; ao religar o worker, o vídeo chega a `ready`
- Com o `video-worker` em execução, a fila `video-processing` tem exatamente um worker conectado
- `docker compose stop video-worker` encerra o processo com código de saída `0`

---

### SI-03.15 — Endpoints de reprodução e download

**Route:** GET /videos/:publicId/playback-url, GET /videos/:publicId/download-url
**Test Specs:** see `nestjs-project/specs/videos-media-urls.plan.md`
**Authorization:** Owner — dono do canal do vídeo; os demais recebem `404`

**Description:** Entregar as URLs assinadas de curta duração para reproduzir e baixar o vídeo processado, servidas direto pelo storage, conforme `### API Contracts`.

**Technical actions:**

1. Adicionar `VideoNotReadyException` em `src/common/exceptions/domain.exception.ts`, conforme `### Error Catalog` (per `phase-02-auth/TD-07`), e criar `src/videos/dto/media-url-response.dto.ts` (`url`, `expires_at`)
2. Adicionar `VideosService.getPlaybackUrl(userId, publicId)` — exige `status = 'ready'`; assina o `GET` do original com `StorageService.presignDownload` e `audience: 'client'`, com validade de `S3_DOWNLOAD_URL_EXPIRES_SECONDS` (per `phase-03-videos/TD-16`, `phase-03-videos/TD-17`, `phase-03-videos/TD-04`)
3. Adicionar `VideosService.getDownloadUrl(userId, publicId)` — mesma regra, passando `original_filename` para o override de `Content-Disposition: attachment` (per `phase-03-videos/TD-16`)
4. Adicionar as duas rotas ao `VideosController`, respondendo a URL em JSON sem redirecionar, com os decorators de OpenAPI (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getPlaybackUrl` e `getDownloadUrl` | Unit: status diferente de `ready` (storage simulado) | `src/videos/videos.service.spec.ts` |
| `VideosService.getPlaybackUrl` e `getDownloadUrl` | Integration: storage real — `Range` com `206`, `Content-Disposition` e expiração | `src/videos/videos.service.integration-spec.ts` |

Os cenários E2E destes endpoints ficam na spec gerada por `/plan-test-specs`.

**Dependencies:** SI-03.8 — busca com verificação de posse; SI-03.4 — `StorageService.presignDownload`

**Acceptance criteria:**

- `GET /videos/:publicId/playback-url` em um vídeo `ready` retorna `200` com `url` e `expires_at` no futuro
- Um `GET` na `url` de reprodução com `Range: bytes=0-99` retorna `206` com 100 bytes, o header `Content-Range` e o `Content-Type` declarado no upload
- `GET /videos/:publicId/download-url` retorna `200`, e um `GET` na `url` devolvida traz `Content-Disposition: attachment` com o nome original do arquivo
- Depois de `expires_at`, um `GET` na URL assinada retorna `403` do storage
- As duas rotas retornam `409` com `error: "VIDEO_NOT_READY"` para um vídeo em `draft`, `processing` ou `error`
- As duas rotas retornam `404` com `error: "VIDEO_NOT_FOUND"` para quem não é o dono e `401` sem access token

---

### SI-03.16 — Documentação e contrato OpenAPI exportado

**Description:** Atualizar o contrato OpenAPI versionado e a documentação de setup e arquitetura com os serviços, as variáveis e o fluxo introduzidos nesta fase.

**Technical actions:**

1. Regenerar `nestjs-project/openapi.json` com `npm run openapi:export`, incluindo as oito operações de `/videos` (per `openapi-docs-nestjs/TD-02`)
2. Atualizar `nestjs-project/README.md` — serviços `minio`, `redis` e `video-worker`, variáveis de ambiente novas, console do storage, como iniciar o worker, os problemas mais comuns (URL assinada com host errado, bucket ausente, worker parado) e a regra de ciclo de vida `AbortIncompleteMultipartUpload` que o bucket de vídeos precisa ter em AWS S3 (per `phase-03-videos/TD-05`, revisão de 2026-12-09)
3. Atualizar `nestjs-project/api.http` com as requisições do fluxo completo: criar, assinar partes, listar partes, concluir, cancelar, consultar, reproduzir e baixar
4. Atualizar `docs/diagrams/software-arch.mermaid` e a seção de arquitetura do `CLAUDE.md` — a fila deixa de ser "TBD" e passa a ser Redis com BullMQ; o storage local é o MinIO (per `phase-03-videos/TD-07`, `phase-03-videos/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `openapi.json` | Integration: documento exportado em sincronia com a aplicação | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.10 e SI-03.11 — rotas de upload; SI-03.14 — serviço do worker; SI-03.15 — rotas de reprodução e download

**Acceptance criteria:**

- `nestjs-project/openapi.json` contém as oito operações de `/videos`, todas com o esquema de segurança `access-token` e as respostas de erro no envelope padrão
- Executar `npm run openapi:export` logo depois de atualizar o arquivo não gera diferença
- O `README.md` descreve como subir o storage, o Redis e o worker e lista todas as variáveis de ambiente novas
- O `api.http` permite executar o fluxo completo de upload contra o ambiente local
- O diagrama de arquitetura e o `CLAUDE.md` nomeiam a tecnologia da fila

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos`. Entidade nova, pertencente ao `VideosModule`.

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Identificador interno. Compõe as chaves de objeto no storage e não é usado nas rotas da API (`phase-03-videos/TD-03`) |
| channel_id | uuid | FK → channels.id, not null | Canal dono do vídeo (`phase-03-videos/TD-17`) |
| public_id | varchar(11) | unique, not null | Identificador público da URL: 11 caracteres URL-safe aleatórios gerados com `node:crypto`, atribuído na criação do rascunho (`phase-03-videos/TD-15`) |
| title | varchar(255) | not null | Preenchido na criação com o nome original do arquivo sem a extensão (`phase-03-videos/TD-05`, revisão de 2026-12-01) |
| original_filename | varchar(255) | not null | Nome original do arquivo enviado (`phase-03-videos/TD-05`, revisão de 2026-12-01) |
| content_type | varchar(100) | not null | Tipo declarado no `POST /videos`; apenas `video/mp4` ou `video/webm` (`phase-03-videos/TD-06`, revisão de 2026-12-09) |
| declared_size_bytes | bigint | not null | Tamanho declarado no `POST /videos` (`phase-03-videos/TD-06`) |
| size_bytes | bigint | nullable | Tamanho real do objeto, lido do storage na conclusão do upload (`phase-03-videos/TD-06`, `phase-03-videos/TD-12`) |
| status | enum | not null, default `'draft'`, values: `'draft'`, `'processing'`, `'ready'`, `'error'` | Enum PostgreSQL. Ciclo linear `draft → processing → ready \| error`; `draft` significa criado com o upload ainda não concluído (`phase-03-videos/TD-10`) |
| upload_id | text | nullable | `UploadId` do multipart upload em andamento; preenchido na criação e limpo quando o upload é concluído (`phase-03-videos/TD-05`) |
| thumbnail_key | varchar(255) | nullable | Chave do thumbnail no bucket de thumbnails; preenchida pelo worker (`phase-03-videos/TD-03`, `phase-03-videos/TD-14`) |
| duration_seconds | double precision | nullable | Extraído pelo `ffprobe` (`phase-03-videos/TD-12`, revisão de 2026-12-01) |
| width | integer | nullable | Idem |
| height | integer | nullable | Idem |
| video_codec | varchar(50) | nullable | Idem |
| audio_codec | varchar(50) | nullable | Idem; permanece nulo quando o arquivo não tem faixa de áudio |
| container_format | varchar(100) | nullable | Idem |
| bitrate | integer | nullable | Idem; em bits por segundo |
| frame_rate | double precision | nullable | Idem; em quadros por segundo |
| failure_reason | varchar(50) | nullable | Motivo da falha quando `status = 'error'`: `INVALID_MEDIA` (falha permanente) ou `PROCESSING_FAILED` (tentativas esgotadas) (`phase-03-videos/TD-11`) |
| created_at | timestamp | not null, auto-generated | `@CreateDateColumn` |
| updated_at | timestamp | not null, auto-generated | `@UpdateDateColumn` |

As colunas `bigint` são expostas como `number` na entidade por meio de um transformer (o driver `pg` devolve `bigint` como string); o limite de 10 GiB cabe com folga em um inteiro seguro de JavaScript.

**Relations:** Video → Channel (many-to-one, owning side via `channel_id`); Channel → Video (one-to-many, lado inverso `videos` adicionado à entidade `Channel`)
**Indexes:** `(public_id)` — unique, `(channel_id)` — FK

#### Object Storage Layout

Dois buckets separados por perfil de acesso (`phase-03-videos/TD-03`). As chaves usam sempre o `id` interno do vídeo, nunca o `public_id`.

| Bucket (env key) | Acesso | Object key | Conteúdo |
|------------------|--------|------------|----------|
| `S3_BUCKET_VIDEOS` | Privado; leitura e escrita apenas por URL assinada | `{video.id}/original` | Arquivo original enviado pelo usuário |
| `S3_BUCKET_THUMBNAILS` | Leitura pública anônima (política aplicada no bootstrap) | `{video.id}/thumbnail.jpg` | Thumbnail JPEG gerado pelo worker |

As partes de uploads abandonados são descartadas pelo próprio servidor de storage. No ambiente local, a limpeza nativa do MinIO remove uploads incompletos com mais de 7 dias (`MINIO_API_STALE_UPLOADS_EXPIRY` no `compose.yaml`), porque o MinIO não suporta a ação de ciclo de vida `AbortIncompleteMultipartUpload`. Em AWS S3, a regra `AbortIncompleteMultipartUpload` é configuração do bucket, provisionada fora da aplicação (`phase-03-videos/TD-05`, revisão de 2026-12-09).

---

### API Contracts

Todos os endpoints exigem autenticação (guard JWT global, `phase-02-auth/TD-02`) e são restritos ao dono do canal (`phase-03-videos/TD-17`). As rotas identificam o vídeo pelo `public_id` (`phase-03-videos/TD-15`), para que as fases seguintes possam ampliar o acesso nas mesmas rotas. Os campos de requisição e resposta usam `snake_case`, como nos endpoints de `/auth`. Os bytes do vídeo nunca passam pela API: o cliente envia as partes direto ao storage por URLs assinadas (`phase-03-videos/TD-05`).

#### POST /videos (SI-03.7)

Cria o rascunho do vídeo e inicia o multipart upload no storage (`phase-03-videos/TD-05`).

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- filename: string, required — nome original do arquivo, 1 a 255 caracteres
- content_type: string, required — `video/mp4` ou `video/webm`
- size_bytes: integer, required — tamanho declarado do arquivo, entre 1 e 10737418240 (10 GiB)

**Response 201:**
- public_id: string — 11 caracteres URL-safe
- title: string — nome original do arquivo sem a extensão
- original_filename: string
- content_type: string
- status: string — `draft`
- size_bytes: integer — tamanho declarado enquanto `draft`; tamanho real armazenado depois da conclusão do upload
- duration_seconds: number | null
- width: integer | null
- height: integer | null
- video_codec: string | null
- audio_codec: string | null
- container_format: string | null
- bitrate: integer | null — bits por segundo
- frame_rate: number | null — quadros por segundo
- thumbnail_url: string | null — URL pública e estável do thumbnail; nula até o processamento terminar
- failure_reason: string | null — `INVALID_MEDIA` ou `PROCESSING_FAILED` quando `status` é `error`
- created_at: string (ISO 8601)
- updated_at: string (ISO 8601)
- upload: object
  - part_size_bytes: integer — tamanho fixo de cada parte, 67108864 (64 MiB); a última parte pode ser menor
  - part_count: integer — número de partes esperado, `ceil(size_bytes / part_size_bytes)`

**Error responses:**
- 422 UNSUPPORTED_VIDEO_TYPE: quando `content_type` não está na lista de tipos aceitos
- 422 VIDEO_TOO_LARGE: quando `size_bytes` excede 10 GiB
- 400 validation error: quando o corpo da requisição falha na validação de schema
- 401: quando o access token está ausente ou inválido

---

#### GET /videos/:publicId (SI-03.8)

Devolve o estado atual do vídeo: status do ciclo de processamento, metadados extraídos e thumbnail.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:** os mesmos campos da resposta 201 de `POST /videos`, exceto `upload`.

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 401: quando o access token está ausente ou inválido

---

#### POST /videos/:publicId/upload/part-urls (SI-03.9)

Assina URLs de `UploadPart` para as partes pedidas. As URLs são assinadas com o endpoint público do storage (`phase-03-videos/TD-04`); o cliente envia cada parte com `PUT` direto ao storage e guarda o header `ETag` da resposta.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- part_numbers: integer[], required — de 1 a 160 itens, sem repetição; cada número entre 1 e `part_count`

**Response 200:**
- parts: array
  - part_number: integer
  - url: string — URL assinada para `PUT` da parte
- expires_at: string (ISO 8601) — instante em que as URLs deixam de valer

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 409 UPLOAD_NOT_IN_PROGRESS: quando o vídeo não está em `draft`. Um rascunho cujo multipart upload o storage já descartou ainda recebe as URLs: a assinatura não consulta o storage, o `PUT` falha no storage e a listagem de partes responde `409` (`phase-03-videos/TD-05`, revisão de 2026-12-12)
- 422 INVALID_UPLOAD_PARTS: quando algum número de parte está fora do intervalo de 1 a `part_count`
- 400 validation error: quando o corpo da requisição falha na validação de schema
- 401: quando o access token está ausente ou inválido

---

#### GET /videos/:publicId/upload/parts (SI-03.9)

Lista as partes já armazenadas, para que o cliente retome um upload interrompido (`phase-03-videos/TD-05`).

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- part_size_bytes: integer
- part_count: integer
- parts: array — vazio quando nenhuma parte foi enviada
  - part_number: integer
  - size_bytes: integer
  - etag: string

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 409 UPLOAD_NOT_IN_PROGRESS: quando o vídeo não está em `draft`, ou quando está em `draft` mas o storage já descartou o multipart upload (limpeza de uploads abandonados)
- 401: quando o access token está ausente ou inválido

---

#### POST /videos/:publicId/upload/complete (SI-03.10)

Conclui o multipart upload, grava o tamanho real, muda o status para `processing` e enfileira o processamento (`phase-03-videos/TD-09`). Antes de concluir, a API compara o tamanho real armazenado com o limite (`phase-03-videos/TD-06`). A chamada é segura para repetir: quando o vídeo já saiu de `draft`, devolve o estado atual sem refazer a conclusão, e enquanto ele estiver em `processing` readiciona o job com o mesmo id, o que não tem efeito se o job já existe.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- parts: array, required — ao menos 1 item
  - part_number: integer, required — a partir de 1
  - etag: string, required — valor do header `ETag` devolvido pelo storage no envio da parte

**Response 200:** os mesmos campos da resposta 200 de `GET /videos/:publicId`, com `status` igual a `processing` na primeira conclusão.

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 422 VIDEO_TOO_LARGE: quando o tamanho real armazenado excede 10 GiB; o multipart upload é abortado e o rascunho é apagado
- 422 INVALID_UPLOAD_PARTS: quando o storage rejeita a lista de partes (parte inexistente, `etag` divergente ou ordem inválida), ou quando o vídeo continua em `draft` e o storage já descartou o multipart upload, sem objeto montado (`phase-03-videos/TD-05`, revisão de 2026-12-12)
- 400 validation error: quando o corpo da requisição falha na validação de schema
- 401: quando o access token está ausente ou inválido

---

#### DELETE /videos/:publicId/upload (SI-03.11)

Cancela o upload em andamento: aborta o multipart upload no storage e apaga o rascunho (`phase-03-videos/TD-05`, revisão de 2026-12-01).

**Request headers:**
- Authorization: Bearer <access_token>

**Response 204:** No content.

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 409 UPLOAD_NOT_IN_PROGRESS: quando o vídeo não está em `draft`. Um rascunho cujo multipart upload o storage já descartou é cancelado normalmente: o rascunho é apagado e a resposta é `204` (`phase-03-videos/TD-05`, revisão de 2026-12-12)
- 401: quando o access token está ausente ou inválido

---

#### GET /videos/:publicId/playback-url (SI-03.15)

Devolve uma URL assinada de curta duração para reprodução. O storage responde a requisições `Range` com `206 Partial Content`, o que permite streaming progressivo e seek sem download completo (`phase-03-videos/TD-16`). A API devolve a URL em JSON, sem redirecionar.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — URL assinada de `GET` do arquivo original, assinada com o endpoint público do storage
- expires_at: string (ISO 8601) — instante em que a URL deixa de valer

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 409 VIDEO_NOT_READY: quando o vídeo não está em `ready`
- 401: quando o access token está ausente ou inválido

---

#### GET /videos/:publicId/download-url (SI-03.15)

Devolve uma URL assinada de curta duração para download. Usa o mesmo objeto da reprodução, com override de `Content-Disposition` que força o salvamento com o nome original do arquivo (`phase-03-videos/TD-16`).

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — URL assinada de `GET` com `Content-Disposition: attachment`
- expires_at: string (ISO 8601) — instante em que a URL deixa de valer

**Error responses:**
- 404 VIDEO_NOT_FOUND: quando não existe vídeo com esse `public_id` ou ele pertence a outro canal
- 409 VIDEO_NOT_READY: quando o vídeo não está em `ready`
- 401: quando o access token está ausente ou inválido

#### Validation Rules — Upload

| Field | Rule | Enforced by |
|-------|------|-------------|
| filename | String não vazia, até 255 caracteres | DTO (`400 VALIDATION_ERROR`) |
| content_type | String não vazia | DTO (`400 VALIDATION_ERROR`) |
| content_type | Um de `video/mp4`, `video/webm` | `VideosService` (`422 UNSUPPORTED_VIDEO_TYPE`) |
| size_bytes | Inteiro maior ou igual a 1 | DTO (`400 VALIDATION_ERROR`) |
| size_bytes | Até 10737418240 (10 GiB) | `VideosService` (`422 VIDEO_TOO_LARGE`) |
| part_numbers | Array de inteiros, 1 a 160 itens, sem repetição, cada item maior ou igual a 1 | DTO (`400 VALIDATION_ERROR`) |
| part_numbers | Cada item até `part_count` do vídeo | `VideosService` (`422 INVALID_UPLOAD_PARTS`) |
| parts | Array com ao menos 1 item; `part_number` inteiro maior ou igual a 1; `etag` string não vazia | DTO (`400 VALIDATION_ERROR`) |

---

### Authorization Matrix

Nenhum endpoint desta fase é público: o guard JWT global protege todos por padrão (`phase-02-auth/TD-02`) e nenhum recebe `@Public()`. O dono é o usuário cujo canal é o `channel_id` do vídeo (`phase-03-videos/TD-17`). Para quem não é o dono a resposta é `404 VIDEO_NOT_FOUND`, igual à de um vídeo inexistente, para não revelar que o rascunho existe.

| Endpoint | Anonymous | Authenticated (não dono) | Owner | Notes |
|----------|-----------|--------------------------|-------|-------|
| POST /videos | ✗ (401) | — | ✓ | Qualquer usuário autenticado cria vídeos no próprio canal |
| GET /videos/:publicId | ✗ (401) | ✗ (404) | ✓ | |
| POST /videos/:publicId/upload/part-urls | ✗ (401) | ✗ (404) | ✓ | Apenas em `draft` |
| GET /videos/:publicId/upload/parts | ✗ (401) | ✗ (404) | ✓ | Apenas em `draft` |
| POST /videos/:publicId/upload/complete | ✗ (401) | ✗ (404) | ✓ | |
| DELETE /videos/:publicId/upload | ✗ (401) | ✗ (404) | ✓ | Apenas em `draft` |
| GET /videos/:publicId/playback-url | ✗ (401) | ✗ (404) | ✓ | Apenas em `ready` |
| GET /videos/:publicId/download-url | ✗ (401) | ✗ (404) | ✓ | Apenas em `ready` |

O bucket de thumbnails tem leitura pública (`phase-03-videos/TD-03`): o `thumbnail_url` de um vídeo pode ser aberto sem autenticação por quem conhecer a URL.

---

### Error Catalog

**Error response format:** o envelope definido na Fase 02 (`phase-02-auth/TD-07`), sem alteração:
```
{ statusCode: number, error: string, message: string }
```
O campo `error` carrega o código de domínio do catálogo. Em erros de validação, `error` é `"VALIDATION_ERROR"` e `message` é um array de mensagens por campo. Os códigos abaixo são novos nesta fase e entram como subclasses de `DomainException`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Qualquer rota `/videos/:publicId` quando não existe vídeo com esse `public_id` ou ele pertence a outro canal |
| UNSUPPORTED_VIDEO_TYPE | 422 | Video content type is not supported | `POST /videos` com `content_type` fora de `video/mp4` e `video/webm` |
| VIDEO_TOO_LARGE | 422 | Video exceeds the maximum allowed size | `POST /videos` com `size_bytes` acima de 10 GiB; `POST /videos/:publicId/upload/complete` quando o tamanho real armazenado excede 10 GiB |
| UPLOAD_NOT_IN_PROGRESS | 409 | Video upload is not in progress | `POST /videos/:publicId/upload/part-urls`, `GET /videos/:publicId/upload/parts` ou `DELETE /videos/:publicId/upload` quando o vídeo não está em `draft`; `GET /videos/:publicId/upload/parts` também quando o vídeo está em `draft` mas o storage já descartou o multipart upload |
| INVALID_UPLOAD_PARTS | 422 | Upload parts are invalid | `POST /videos/:publicId/upload/part-urls` com número de parte fora de 1 a `part_count`; `POST /videos/:publicId/upload/complete` quando o storage rejeita a lista de partes, ou quando o vídeo continua em `draft` e o storage já descartou o multipart upload |
| VIDEO_NOT_READY | 409 | Video is not ready | `GET /videos/:publicId/playback-url` ou `GET /videos/:publicId/download-url` quando o vídeo não está em `ready` |

As falhas de processamento não são erros HTTP: ficam registradas em `videos.failure_reason` e aparecem no campo `failure_reason` da representação do vídeo (ver `### Events/Messages`).

---

### Events/Messages

Fila BullMQ `video-processing` sobre Redis (`phase-03-videos/TD-07`). A API só publica; o consumidor roda apenas no processo do worker (`phase-03-videos/TD-08`).

#### process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

`videoId` é o `id` interno do vídeo.

**Producer:** `VideoProcessingProducer`, chamado por `VideosService` na conclusão do upload (per `phase-03-videos/TD-09`)
**Consumer:** `VideoProcessor`, registrado apenas no módulo do worker (per `phase-03-videos/TD-08`)
**Trigger:** `POST /videos/:publicId/upload/complete` conclui o multipart upload e muda o status para `processing`
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-11`). O `jobId` é o `id` do vídeo, então readicionar o job enquanto ele existe não cria duplicata (per `phase-03-videos/TD-09`). O processador é idempotente: se o vídeo não está em `processing`, o job termina sem fazer nada.

**Job options:** `jobId: video.id`; `attempts: 3`; `backoff: { type: 'exponential', delay: 5000 }`; `removeOnComplete: true`; `removeOnFail: false`, para manter o job que falhou disponível para inspeção (per `phase-03-videos/TD-11`).

**Outcomes:**

| Resultado | Efeito no vídeo |
|-----------|-----------------|
| Sucesso | `status = 'ready'`; metadados do `ffprobe` e `thumbnail_key` gravados (per `phase-03-videos/TD-12`, `phase-03-videos/TD-14`) |
| Falha permanente — o arquivo não é um vídeo legível ou não tem faixa de vídeo | O processador lança `UnrecoverableError`, sem novas tentativas; `status = 'error'`, `failure_reason = 'INVALID_MEDIA'` (per `phase-03-videos/TD-11`) |
| Falha transitória — storage, rede ou banco indisponível | Nova tentativa com backoff exponencial; esgotadas as 3 tentativas, `status = 'error'`, `failure_reason = 'PROCESSING_FAILED'` (per `phase-03-videos/TD-11`) |
| Worker interrompido durante o job | O job é recuperado pela detecção de jobs travados da fila e executado de novo (per `phase-03-videos/TD-11`) |

O worker lê o arquivo original por uma URL assinada de `GET` gerada com o endpoint interno do storage, sem baixar o arquivo inteiro (per `phase-03-videos/TD-13`). O thumbnail é o frame a 10% da duração informada pelo `ffprobe`; quando a duração é desconhecida, usa-se o frame no instante fixo de 1 segundo (per `phase-03-videos/TD-14`).

---

<!-- phase-a-complete -->

## Dependency Map

Vários SIs têm mais de uma dependência; cada um aparece uma vez, sob a dependência principal, e as demais vêm indicadas na própria linha.

```
SI-03.1 (root) — Infra
├── SI-03.3 — depends on SI-03.1 (storage no Compose e AWS SDK) + SI-03.2 (namespace storage)
│   └── SI-03.4 — depends on SI-03.3 (clientes S3 e buckets)
│       └── SI-03.7 — depends on SI-03.4 (StorageService) + SI-03.2 (limites) + SI-03.5 (entidade Video)
│           └── SI-03.8 — depends on SI-03.7 (service, controller e representação)
│               ├── SI-03.9 — depends on SI-03.8 (busca com verificação de posse)
│               │   ├── SI-03.10 — depends on SI-03.9 (envio das partes) + SI-03.6 (produtor da fila)
│               │   └── SI-03.11 — depends on SI-03.9 (envio das partes)
│               └── SI-03.15 — depends on SI-03.8 (verificação de posse) + SI-03.4 (URLs assinadas)
├── SI-03.6 — depends on SI-03.1 (Redis no Compose e BullMQ) + SI-03.2 (namespace queue)
└── SI-03.12 — depends on SI-03.1 (binários do FFmpeg)
    └── SI-03.13 — depends on SI-03.12 (MediaModule) + SI-03.4 (StorageService) + SI-03.5 (entidade Video) + SI-03.6 (fila)
        └── SI-03.14 — depends on SI-03.13 (módulo do worker)
            └── SI-03.16 — depends on SI-03.14 (worker) + SI-03.10, SI-03.11, SI-03.15 (rotas completas)
SI-03.2 (root, independent) — Configuração
SI-03.5 (root, independent) — Entidade Video
```

Ordem de execução sugerida: SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12 → SI-03.13 → SI-03.14 → SI-03.15 → SI-03.16.

---

## Deliverables

- [ ] SI-03.1 — Infra: storage, Redis e FFmpeg no ambiente Docker
- [ ] SI-03.2 — Configuração de storage, fila e limites de upload
- [ ] SI-03.3 — StorageModule: clientes S3 e bootstrap dos buckets
- [ ] SI-03.4 — StorageService: multipart, objetos e URLs assinadas
- [ ] SI-03.5 — Entidade Video e migration
- [ ] SI-03.6 — Fila de processamento: conexão BullMQ e produtor
- [ ] SI-03.7 — Endpoint POST /videos
- [ ] SI-03.8 — Endpoint GET /videos/:publicId
- [ ] SI-03.9 — Endpoints de partes do upload: assinar URLs e listar partes
- [ ] SI-03.10 — Endpoint POST /videos/:publicId/upload/complete
- [ ] SI-03.11 — Endpoint DELETE /videos/:publicId/upload
- [ ] SI-03.12 — MediaModule: wrapper tipado de ffprobe e ffmpeg
- [ ] SI-03.13 — Processamento do vídeo: metadados, thumbnail e status final
- [ ] SI-03.14 — Entrypoint do worker e serviço no Compose
- [ ] SI-03.15 — Endpoints de reprodução e download
- [ ] SI-03.16 — Documentação e contrato OpenAPI exportado

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
