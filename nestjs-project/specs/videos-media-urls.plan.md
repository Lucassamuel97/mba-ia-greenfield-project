---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.15
target_file: test/videos-media-urls.e2e-spec.ts
---

# Reprodução e download — Test Plan

## Application Overview

`GET /videos/:publicId/playback-url` e `GET /videos/:publicId/download-url` devolvem, em JSON e sem redirecionar, uma URL assinada de curta duração para o arquivo original no storage. A URL de reprodução aceita requisições `Range` e o storage responde `206 Partial Content`, o que permite streaming progressivo e seek. A URL de download aponta para o mesmo objeto, com override de `Content-Disposition` que força o salvamento com o nome original do arquivo. As duas rotas só valem para vídeos em `ready` e são restritas ao dono do canal.

## Test Scenarios

### 1. GET /videos/:publicId/playback-url

**Setup:** `beforeAll` sobe o `AppModule` com `Test.createTestingModule(...)`, aplicando o `ValidationPipe` global e os filtros `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; o storage usa os buckets de teste de `src/test/storage.ts` (endpoint público igual ao interno, para que o próprio teste alcance as URLs assinadas), a fila usa o prefixo de teste de `src/test/queue.ts` e o tamanho de parte é 5 MiB (`5242880`). Nenhum worker roda nesta suíte. `beforeEach` executa `cleanAllTables` e limpa o `ThrottlerStorage`. Os usuários são criados pelo fluxo real de registro, confirmação de e-mail e login. O vídeo pronto é preparado assim: `POST /videos` com `filename: "Minha Aula.mp4"` e `content_type: "video/mp4"`, envio de um conteúdo binário de 1024 bytes como parte 1 (o storage não inspeciona o conteúdo, e nenhum worker o processa nesta suíte), `POST /videos/:publicId/upload/complete` e, por fim, atualização da linha para `status = 'ready'`. `afterAll` remove os buckets de teste e fecha a aplicação.

#### 1.1. devolve-url-assinada-de-reproducao

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono faz `GET /videos/:publicId/playback-url` de um vídeo pronto
    - expect: status `200` (sem redirecionamento)
    - expect: body com `url` não vazia e `expires_at` como data ISO 8601 no futuro

#### 1.2. storage-atende-range-com-206

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono obtém a URL de reprodução e faz `GET` nela com o header `Range: bytes=0-99`, sem header `Authorization`
    - expect: status `206` do storage
    - expect: corpo com exatamente 100 bytes, iguais aos 100 primeiros bytes do arquivo enviado
    - expect: header `Content-Range` começando com `bytes 0-99/`
    - expect: header `Content-Type: video/mp4`

### 2. GET /videos/:publicId/download-url

**Setup:** o mesmo do grupo 1.

#### 2.1. devolve-url-que-forca-o-download

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono faz `GET /videos/:publicId/download-url` de um vídeo pronto
    - expect: status `200` com `url` não vazia e `expires_at` no futuro
  2. `GET` na `url` devolvida, sem header `Authorization`
    - expect: status `200` do storage com o conteúdo completo do arquivo enviado
    - expect: header `Content-Disposition` com `attachment` e o nome `Minha Aula.mp4`

### 3. Regras comuns às duas rotas

**Setup:** o mesmo do grupo 1; o cenário 3.1 usa uma instância própria da aplicação com `S3_DOWNLOAD_URL_EXPIRES_SECONDS` configurado em `1`.

#### 3.1. url-deixa-de-valer-apos-expirar

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono obtém a URL de reprodução e a URL de download de um vídeo pronto, com validade de 1 segundo
    - expect: status `200` nas duas chamadas
  2. Depois de passado o instante de `expires_at`, `GET` em cada uma das duas URLs
    - expect: status `403` do storage nas duas

#### 3.2. rejeita-video-que-nao-esta-pronto

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O dono cria três vídeos e o teste deixa as linhas em `status = 'draft'`, `'processing'` e `'error'`, respectivamente
    - expect: preparação concluída sem erro
  2. O dono faz `GET /videos/:publicId/playback-url` em cada um dos três
    - expect: status `409` nas três chamadas
    - expect: body `{ statusCode: 409, error: "VIDEO_NOT_READY", message: "Video is not ready" }`
  3. O dono faz `GET /videos/:publicId/download-url` em cada um dos três
    - expect: status `409` com `error: "VIDEO_NOT_READY"` nas três chamadas

#### 3.3. restringe-as-rotas-ao-dono

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-10T02:38:01Z

**Steps:**
  1. O usuário A tem um vídeo pronto; o usuário B, autenticado, faz `GET /videos/:publicId/playback-url` e `GET /videos/:publicId/download-url` desse vídeo
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"` nas duas
  2. As duas rotas são chamadas sem header `Authorization`
    - expect: status `401` nas duas
