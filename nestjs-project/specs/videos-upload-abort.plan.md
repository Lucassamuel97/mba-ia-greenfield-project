---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: test/videos-upload-abort.e2e-spec.ts
---

# DELETE /videos/:publicId/upload — Test Plan

## Application Overview

`DELETE /videos/:publicId/upload` cancela um upload em andamento: aborta o multipart upload no storage, o que descarta as partes já enviadas, e apaga o rascunho do vídeo. Só vale enquanto o vídeo está em `draft`; depois que o upload foi concluído, a rota responde `409 UPLOAD_NOT_IN_PROGRESS` e não altera nada. É restrita ao dono do canal.

## Test Scenarios

### 1. DELETE /videos/:publicId/upload

**Setup:** `beforeAll` sobe o `AppModule` com `Test.createTestingModule(...)`, aplicando o `ValidationPipe` global e os filtros `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; o storage usa os buckets de teste de `src/test/storage.ts` (endpoint público igual ao interno), a fila usa o prefixo de teste de `src/test/queue.ts` e o tamanho de parte é 5 MiB (`5242880`). `beforeEach` executa `cleanAllTables` e limpa o `ThrottlerStorage`. Os usuários são criados pelo fluxo real de registro, confirmação de e-mail e login; o vídeo é criado com `POST /videos` (`size_bytes: 1024`). `afterAll` remove os buckets de teste e fecha a aplicação.

#### 1.1. cancela-upload-e-apaga-o-rascunho

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria um vídeo e faz `DELETE /videos/:publicId/upload`
    - expect: status `204`
    - expect: corpo da resposta vazio
  2. O dono faz `GET /videos/:publicId`
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. Conta as linhas da tabela `videos`
    - expect: a linha do vídeo não existe mais

#### 1.2. descarta-as-partes-ja-enviadas

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria um vídeo, pede a URL da parte 1 e envia 1024 bytes com `PUT`; o teste guarda o `id` interno e o `upload_id` da linha
    - expect: o storage responde `200` ao envio da parte
  2. O dono faz `DELETE /videos/:publicId/upload`
    - expect: status `204`
  3. Verifica o bucket de vídeos para a chave `{id}/original`
    - expect: não resta multipart upload em andamento para a chave
    - expect: listar as partes com o `upload_id` guardado falha porque o upload não existe mais
    - expect: o objeto `{id}/original` não existe

#### 1.3. rejeita-video-fora-de-draft

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria três vídeos e o teste atualiza as linhas para `status = 'processing'`, `'ready'` e `'error'`, respectivamente
    - expect: preparação concluída sem erro
  2. O dono faz `DELETE /videos/:publicId/upload` em cada um dos três
    - expect: status `409` nas três chamadas
    - expect: body `{ statusCode: 409, error: "UPLOAD_NOT_IN_PROGRESS", message: "Video upload is not in progress" }`
  3. O dono faz `GET /videos/:publicId` em cada um dos três
    - expect: status `200`, cada vídeo com o mesmo `status` de antes da chamada

#### 1.4. restringe-a-rota-ao-dono

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O usuário A cria um vídeo; o usuário B, autenticado, faz `DELETE /videos/:publicId/upload`
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. O usuário A faz `GET /videos/:publicId`
    - expect: status `200` com `status: "draft"` (o vídeo não foi apagado)
  3. `DELETE /videos/:publicId/upload` sem header `Authorization`
    - expect: status `401`
    - expect: o vídeo continua existindo
