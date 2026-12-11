---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: test/videos-get.e2e-spec.ts
---

# GET /videos/:publicId — Test Plan

## Application Overview

`GET /videos/:publicId` devolve ao dono o estado atual do vídeo: status do ciclo de processamento, metadados extraídos, thumbnail e motivo de falha. É o endpoint que o cliente consulta para acompanhar o processamento. O acesso é restrito ao dono do canal: para qualquer outro usuário autenticado a resposta é `404 VIDEO_NOT_FOUND`, idêntica à de um vídeo que não existe, para não revelar que o rascunho existe.

## Test Scenarios

### 1. GET /videos/:publicId

**Setup:** `beforeAll` sobe o `AppModule` com `Test.createTestingModule(...)`, aplicando o `ValidationPipe` global e os filtros `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; o storage usa os buckets de teste de `src/test/storage.ts` (endpoint público igual ao interno) e a fila usa o prefixo de teste de `src/test/queue.ts`. `beforeEach` executa `cleanAllTables` e limpa o `ThrottlerStorage`. Os usuários são criados pelo fluxo real de registro, confirmação de e-mail e login; o vídeo é criado com `POST /videos`. `afterAll` remove os buckets de teste e fecha a aplicação.

#### 1.1. dono-consulta-rascunho

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria um vídeo com `POST /videos` e em seguida faz `GET /videos/:publicId` com o `public_id` devolvido
    - expect: status `200`
    - expect: body com o mesmo `public_id`, `status: "draft"`, `title` e `original_filename` da criação
    - expect: `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec`, `container_format`, `bitrate` e `frame_rate` nulos
    - expect: `thumbnail_url: null` e `failure_reason: null`
    - expect: o body não contém as chaves `id`, `channel_id` nem `upload`

#### 1.2. outro-usuario-recebe-404

**Covers AC:** #2, #3
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O usuário A cria um vídeo com `POST /videos`; o usuário B, autenticado, faz `GET /videos/:publicId` com o `public_id` desse vídeo
    - expect: status `404`
    - expect: body `{ statusCode: 404, error: "VIDEO_NOT_FOUND", message: "Video not found" }`
  2. O usuário B faz `GET /videos/:publicId` com um `public_id` de 11 caracteres que não existe
    - expect: status `404`
    - expect: body idêntico ao do passo 1

#### 1.3. rejeita-requisicao-sem-token

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. `GET /videos/:publicId` de um vídeo existente, sem header `Authorization`
    - expect: status `401`

#### 1.4. thumbnail-url-publica

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria um vídeo; o teste grava um JPEG no bucket de thumbnails na chave `{id}/thumbnail.jpg` e atualiza a linha do vídeo com essa `thumbnail_key` e `status = 'ready'`
    - expect: preparação concluída sem erro
  2. O dono faz `GET /videos/:publicId`
    - expect: status `200` com `status: "ready"` e `thumbnail_url` não nula
  3. `GET` na `thumbnail_url` devolvida, sem nenhum header de autenticação
    - expect: status `200` do storage com `Content-Type: image/jpeg`
