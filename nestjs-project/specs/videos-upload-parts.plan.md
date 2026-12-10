---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: test/videos-upload-parts.e2e-spec.ts
---

# Partes do upload — Test Plan

## Application Overview

Dois endpoints sustentam o envio do arquivo direto ao storage. `POST /videos/:publicId/upload/part-urls` assina, para o endpoint público do storage, as URLs de `UploadPart` das partes pedidas; o cliente envia cada parte com `PUT` e guarda o header `ETag` da resposta. `GET /videos/:publicId/upload/parts` lista as partes já armazenadas, o que permite retomar um upload interrompido. Os dois só valem enquanto o vídeo está em `draft` e são restritos ao dono do canal.

## Test Scenarios

### 1. POST /videos/:publicId/upload/part-urls

**Setup:** `beforeAll` sobe o `AppModule` com `Test.createTestingModule(...)`, aplicando o `ValidationPipe` global e os filtros `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; o storage usa os buckets de teste de `src/test/storage.ts` (endpoint público igual ao interno, para que o próprio teste alcance as URLs assinadas), a fila usa o prefixo de teste de `src/test/queue.ts` e o tamanho de parte é configurado em 5 MiB (`5242880`). `beforeEach` executa `cleanAllTables` e limpa o `ThrottlerStorage`. Os usuários são criados pelo fluxo real de registro, confirmação de e-mail e login; o vídeo é criado com `POST /videos`. `afterAll` remove os buckets de teste e fecha a aplicação.

#### 1.1. assina-urls-das-partes-pedidas

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O dono cria um vídeo com `size_bytes: 6291456` (duas partes de 5 MiB) e faz `POST /videos/:publicId/upload/part-urls` com body `{ part_numbers: [1, 2] }`
    - expect: status `200`
    - expect: `parts` com duas entradas, `part_number` 1 e 2, cada uma com `url` não vazia
    - expect: `expires_at` é uma data ISO 8601 no futuro

#### 1.2. url-assinada-aceita-o-envio-da-parte

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O dono cria um vídeo com `size_bytes: 1024` e pede a URL da parte 1
    - expect: status `200` com uma entrada em `parts`
  2. `PUT` de 1024 bytes na `url` devolvida, sem header `Authorization`
    - expect: status `200` do storage
    - expect: a resposta traz o header `ETag`

#### 1.3. rejeita-numero-de-parte-fora-do-intervalo

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O dono cria um vídeo com `size_bytes: 1024` (`part_count` 1) e faz `POST /videos/:publicId/upload/part-urls` com `{ part_numbers: [2] }`
    - expect: status `422`
    - expect: body `{ statusCode: 422, error: "INVALID_UPLOAD_PARTS", message: "Upload parts are invalid" }`

#### 1.4. rejeita-body-invalido

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos/:publicId/upload/part-urls` do dono com `{ part_numbers: [] }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. `POST /videos/:publicId/upload/part-urls` do dono com `{ part_numbers: [1, 1] }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`

### 2. GET /videos/:publicId/upload/parts

**Setup:** o mesmo do grupo 1.

#### 2.1. lista-partes-antes-e-depois-do-envio

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O dono cria um vídeo com `size_bytes: 1024` e faz `GET /videos/:publicId/upload/parts`
    - expect: status `200` com `parts: []`, `part_size_bytes: 5242880` e `part_count: 1`
  2. O dono pede a URL da parte 1, envia 1024 bytes com `PUT` e faz `GET /videos/:publicId/upload/parts` de novo
    - expect: status `200`
    - expect: `parts` com uma entrada: `part_number: 1`, `size_bytes: 1024` e `etag` igual ao header `ETag` devolvido pelo storage no envio

### 3. Regras comuns às duas rotas

**Setup:** o mesmo do grupo 1.

#### 3.1. rejeita-video-fora-de-draft

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O dono cria um vídeo e o teste atualiza a linha para `status = 'processing'`
    - expect: preparação concluída sem erro
  2. `POST /videos/:publicId/upload/part-urls` do dono com `{ part_numbers: [1] }`
    - expect: status `409`
    - expect: body `{ statusCode: 409, error: "UPLOAD_NOT_IN_PROGRESS", message: "Video upload is not in progress" }`
  3. `GET /videos/:publicId/upload/parts` do dono
    - expect: status `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`

#### 3.2. restringe-as-rotas-ao-dono

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O usuário A cria um vídeo; o usuário B, autenticado, faz `POST /videos/:publicId/upload/part-urls` com `{ part_numbers: [1] }`
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. O usuário B faz `GET /videos/:publicId/upload/parts` do mesmo vídeo
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. As duas rotas são chamadas sem header `Authorization`
    - expect: status `401` nas duas
