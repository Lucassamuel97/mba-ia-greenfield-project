---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-create.e2e-spec.ts
---

# POST /videos — Test Plan

## Application Overview

`POST /videos` é o primeiro passo do fluxo de upload: cria o rascunho do vídeo no canal do usuário autenticado e inicia o multipart upload no storage. A API recebe apenas o nome do arquivo, o tipo e o tamanho declarados; os bytes do vídeo nunca passam por ela. A resposta traz a representação do vídeo (identificado pelo `public_id` de 11 caracteres, nunca pelo `id` interno) e o objeto `upload`, com o tamanho fixo de parte e o número de partes esperado. O tipo fora da lista aceita e o tamanho acima do limite são rejeitados antes de qualquer escrita.

## Test Scenarios

### 1. POST /videos

**Setup:** `beforeAll` sobe o `AppModule` com `Test.createTestingModule(...)`, aplicando o `ValidationPipe` global e os filtros `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; o storage usa os buckets de teste de `src/test/storage.ts` (endpoint público igual ao interno) e a fila usa o prefixo de teste de `src/test/queue.ts`; os limites ficam nos valores padrão (parte de 64 MiB, máximo de 10 GiB). `beforeEach` executa `cleanAllTables` e limpa o `ThrottlerStorage`. Os usuários são criados pelo fluxo real de registro, confirmação de e-mail e login. `afterAll` remove os buckets de teste e fecha a aplicação.

#### 1.1. cria-rascunho-e-devolve-plano-de-upload

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos` com Bearer token válido e body `{ filename: "Minha Aula.mp4", content_type: "video/mp4", size_bytes: 150000000 }`
    - expect: status `201`
    - expect: body com `status: "draft"`, `title: "Minha Aula"`, `original_filename: "Minha Aula.mp4"` e `content_type: "video/mp4"`
    - expect: `public_id` com 11 caracteres do alfabeto URL-safe (`A-Z`, `a-z`, `0-9`, `-`, `_`)
    - expect: `upload.part_size_bytes: 67108864` e `upload.part_count: 3`
    - expect: `size_bytes: 150000000`; os oito campos de metadados, `thumbnail_url` e `failure_reason` nulos
    - expect: o body não contém as chaves `id` nem `channel_id`
  2. Consulta a tabela `videos` pelo `public_id` devolvido
    - expect: existe uma linha com `status = 'draft'` cujo `channel_id` é o canal do usuário autenticado

#### 1.2. inicia-multipart-upload-no-storage

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos` com Bearer token válido e body válido
    - expect: status `201`
  2. Lê `upload_id` da linha criada e lista as partes desse multipart upload no bucket de vídeos, na chave `{id}/original`
    - expect: o multipart upload existe no storage
    - expect: a lista de partes está vazia

#### 1.3. rejeita-tipo-nao-suportado

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos` com Bearer token válido e body `{ filename: "clip.mov", content_type: "video/quicktime", size_bytes: 1024 }`
    - expect: status `422`
    - expect: body `{ statusCode: 422, error: "UNSUPPORTED_VIDEO_TYPE", message: "Video content type is not supported" }`
  2. Conta as linhas da tabela `videos`
    - expect: nenhuma linha foi criada

#### 1.4. rejeita-tamanho-acima-do-limite

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos` com Bearer token válido e body `{ filename: "grande.mp4", content_type: "video/mp4", size_bytes: 10737418241 }`
    - expect: status `422`
    - expect: body com `error: "VIDEO_TOO_LARGE"`
  2. Conta as linhas da tabela `videos`
    - expect: nenhuma linha foi criada
  3. `POST /videos` com `size_bytes: 10737418240` (exatamente o limite)
    - expect: status `201` com `upload.part_count: 160`

#### 1.5. rejeita-body-invalido

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos` com Bearer token válido e body sem `filename`
    - expect: status `400`
    - expect: body com `error: "VALIDATION_ERROR"` e `message` como array de mensagens

#### 1.6. rejeita-requisicao-sem-token

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. `POST /videos` sem header `Authorization` e com body válido
    - expect: status `401`
  2. Conta as linhas da tabela `videos`
    - expect: nenhuma linha foi criada

#### 1.7. gera-public-id-distinto-por-video

**Covers AC:** #8
**Source:** auto
**Last sync:** 2026-12-10T01:51:27Z

**Steps:**
  1. O mesmo usuário faz `POST /videos` duas vezes com o mesmo body válido
    - expect: as duas respostas têm status `201`
    - expect: os dois valores de `public_id` são diferentes
