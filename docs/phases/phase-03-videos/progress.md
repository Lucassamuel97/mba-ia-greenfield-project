# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/16 completed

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
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.4 — StorageService: multipart, objetos e URLs assinadas
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.5 — Entidade Video e migration
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.6 — Fila de processamento: conexão BullMQ e produtor
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.7 — Endpoint POST /videos
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.8 — Endpoint GET /videos/:publicId
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.9 — Endpoints de partes do upload: assinar URLs e listar partes
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.10 — Endpoint POST /videos/:publicId/upload/complete
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.11 — Endpoint DELETE /videos/:publicId/upload
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.12 — MediaModule: wrapper tipado de ffprobe e ffmpeg
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.13 — Processamento do vídeo: metadados, thumbnail e status final
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.14 — Entrypoint do worker e serviço no Compose
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.15 — Endpoints de reprodução e download
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.16 — Documentação e contrato OpenAPI exportado
- **Status:** pending
- **Tests:** no tests
- **Observations:** none
