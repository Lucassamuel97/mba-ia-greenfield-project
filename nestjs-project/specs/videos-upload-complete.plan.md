---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:publicId/upload/complete — Test Plan

## Application Overview

`POST /videos/:publicId/upload/complete` fecha o fluxo de upload. A API soma o tamanho real das partes armazenadas e o compara com o limite; dentro do limite, conclui o multipart upload no storage, grava o tamanho real, leva o vídeo de `draft` a `processing` e publica o job `process-video` na fila `video-processing`, com o `id` interno do vídeo como id do job. A chamada é segura para repetir: enquanto o vídeo está em `processing` devolve o estado atual sem duplicar o job. Acima do limite, o upload é abortado e o rascunho é apagado.

## Test Scenarios

### 1. POST /videos/:publicId/upload/complete

**Setup:** `beforeAll` sobe o `AppModule` com `Test.createTestingModule(...)`, aplicando o `ValidationPipe` global e os filtros `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; o storage usa os buckets de teste de `src/test/storage.ts` (endpoint público igual ao interno), a fila usa o prefixo de teste de `src/test/queue.ts`, o tamanho de parte é 5 MiB (`5242880`) e o tamanho máximo é 1 MiB (`1048576`). Nenhum worker roda nesta suíte, então os jobs publicados ficam aguardando na fila. `beforeEach` executa `cleanAllTables`, limpa o `ThrottlerStorage` e esvazia a fila de teste. Os usuários são criados pelo fluxo real de registro, confirmação de e-mail e login. Cada cenário parte de um vídeo criado com `POST /videos` (`size_bytes: 1024`, uma parte) cuja parte 1 foi enviada com `PUT` na URL assinada, guardando o `ETag` devolvido. `afterAll` remove os buckets de teste e fecha a aplicação.

#### 1.1. conclui-upload-e-leva-o-video-a-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono envia a parte 1 com 1024 bytes e faz `POST /videos/:publicId/upload/complete` com `{ parts: [{ part_number: 1, etag: <ETag da parte 1> }] }`
    - expect: status `200`
    - expect: body com `status: "processing"` e `size_bytes: 1024`
    - expect: o body não contém a chave `upload`
  2. Lê o objeto `{id}/original` no bucket de vídeos
    - expect: o objeto existe e tem 1024 bytes
  3. O dono faz `GET /videos/:publicId`
    - expect: status `200` com `status: "processing"`

#### 1.2. publica-o-job-de-processamento

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono conclui o upload com a lista correta de partes
    - expect: status `200`
  2. Busca na fila `video-processing` o job cujo id é o `id` interno do vídeo
    - expect: o job existe, tem nome `process-video` e payload `{ videoId: <id interno> }`

#### 1.3. repeticao-nao-duplica-o-job

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono conclui o upload e repete a mesma chamada com o mesmo body
    - expect: as duas respostas têm status `200` e `status: "processing"`
  2. Conta os jobs da fila `video-processing`
    - expect: existe um único job para o vídeo

#### 1.4. rejeita-etag-divergente

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono envia a parte 1 e faz `POST /videos/:publicId/upload/complete` com `{ parts: [{ part_number: 1, etag: "\"00000000000000000000000000000000\"" }] }`
    - expect: status `422`
    - expect: body `{ statusCode: 422, error: "INVALID_UPLOAD_PARTS", message: "Upload parts are invalid" }`
  2. O dono faz `GET /videos/:publicId`
    - expect: status `200` com `status: "draft"`
  3. Conta os jobs da fila `video-processing`
    - expect: nenhum job foi publicado

#### 1.5. rejeita-tamanho-real-acima-do-limite

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria um vídeo declarando `size_bytes: 1024`, envia na parte 1 um conteúdo de 2 MiB (acima do limite configurado de 1 MiB) e faz `POST /videos/:publicId/upload/complete` com o `ETag` dessa parte
    - expect: status `422`
    - expect: body `{ statusCode: 422, error: "VIDEO_TOO_LARGE", message: "Video exceeds the maximum allowed size" }`
  2. O dono faz `GET /videos/:publicId`
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. Verifica o bucket de vídeos para a chave `{id}/original`
    - expect: o objeto não existe
    - expect: não resta multipart upload em andamento nem partes para a chave
  4. Conta os jobs da fila `video-processing`
    - expect: nenhum job foi publicado

#### 1.6. rejeita-body-invalido

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. `POST /videos/:publicId/upload/complete` do dono com `{ parts: [] }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`

#### 1.7. restringe-a-rota-ao-dono

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O usuário A cria um vídeo e envia a parte 1; o usuário B, autenticado, faz `POST /videos/:publicId/upload/complete` com o `ETag` correto
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. O usuário A faz `GET /videos/:publicId`
    - expect: status `200` com `status: "draft"`
  3. `POST /videos/:publicId/upload/complete` sem header `Authorization`
    - expect: status `401`
