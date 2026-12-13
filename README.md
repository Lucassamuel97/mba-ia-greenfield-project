# StreamTube — Plataforma de Compartilhamento de Vídeos

Projeto da disciplina **Desenvolvimento de Aplicações de IA** do MBA de Engenharia de Software com IA da [Full Cycle](https://fullcycle.com.br).

Este é um projeto greenfield desenvolvido para demonstrar como construir uma aplicação do zero utilizando IA de forma adequada no processo de desenvolvimento.

Este repositório é um fork do [projeto do curso](https://github.com/devfullcycle/mba-ia-greenfield-project) e contém a entrega do desafio da **Fase 03 — Upload e Processamento de Vídeos**, construída sobre as Fases 01 e 02.

| | |
|---|---|
| 🤖 Como a fase foi construída com IA | [Wiki: Fluxo de desenvolvimento com IA](https://github.com/Lucassamuel97/mba-ia-greenfield-project/wiki/Fluxo-de-desenvolvimento-com-IA) |
| 🧭 Decisões técnicas da Fase 03 | [docs/decisions/technical-decisions-phase-03-videos.md](./docs/decisions/technical-decisions-phase-03-videos.md) |
| 🗺️ Plano e andamento da Fase 03 | [docs/phases/phase-03-videos/](./docs/phases/phase-03-videos/) |
| 📄 Enunciado do desafio | [desafio.md](./desafio.md) |

## Professor

<a href="https://github.com/argentinaluiz">
    <img src="https://avatars.githubusercontent.com/u/4926329?v=4?s=100" width="100px;" alt=""/>
    <br />
    <sub>
        <b>Luiz Carlos</b>
    </sub>
</a>

---

## Quadro Branco

- [Quadro Branco](./whiteboard.png)

---

## 🎨 Design System (Figma)

- [FC Tube.fig](./FC%20Tube.fig) — arquivo-fonte do **design system** do projeto no Figma.
- [FC Tube sem padrão.fig](./FC%20Tube%20sem%20padrao.fig) — arquivo-fonte puro, sem tokens, cores, tipografia e espaçamento.

Contém os fundamentos visuais do StreamTube — tokens (cores, tipografia, espaçamento, raios), componentes e as telas da plataforma. É a referência de design para a implementação do frontend: os componentes em `next-frontend/components/ui` (shadcn) e os tokens em `next-frontend/app/globals.css` derivam deste arquivo. Abra-o no Figma (`Arquivo → Importar`) para consultar especificações e estados visuais.

---

## 📋 Pré-requisitos

- Docker e Docker Compose
- Node.js v25+ (para rodar os testes E2E do Playwright no host)
- npm

## 🏗️ Arquitetura

O projeto é um monorepo baseado em containers Docker. Cada subprojeto sobe sua própria stack via `docker compose`.

- **Frontend** (Next.js 16, App Router + React Server Components) — interface da plataforma. Segue o **modelo BFF**: o navegador nunca chama a API NestJS diretamente; todo tráfego passa por Route Handlers same-origin em `app/api/**`, que fazem proxy server-side para a API.
- **API** (NestJS 11) — regras de negócio, autenticação (JWT + refresh token rotation), envio de e-mails, acesso ao banco, assinatura das URLs de upload e reprodução, e publicação dos jobs de processamento.
- **Database** (PostgreSQL 17) — usuários, canais, tokens de autenticação e vídeos.
- **Email Service** (Mailpit) — captura os e-mails transacionais (confirmação de conta e recuperação de senha) em uma UI local.
- **Video Worker** (FFmpeg) — segundo processo do `nestjs-project` (`src/worker.ts`), em container próprio. Consome a fila, extrai os metadados com `ffprobe` e gera a thumbnail com `ffmpeg`.
- **Object Storage** (S3; MinIO localmente) — arquivos de vídeo (bucket privado) e thumbnails (bucket público). O navegador envia e reproduz os vídeos direto no storage, por URLs assinadas.
- **Message Queue** (BullMQ sobre Redis) — fila `video-processing`, com 3 tentativas e backoff exponencial.

O diagrama de arquitetura completo (C4) está em `docs/diagrams/software-arch.mermaid`.

### Fluxo de upload e processamento

O arquivo de vídeo nunca passa pela API: ela só cria, assina, conclui ou cancela.

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente
    participant API as API (NestJS)
    participant S3 as Object Storage (MinIO/S3)
    participant Q as Fila (BullMQ/Redis)
    participant W as Video Worker (FFmpeg)
    participant DB as PostgreSQL

    C->>API: POST /videos
    API->>S3: inicia o multipart upload
    API->>DB: cria o vídeo como draft
    API-->>C: publicId e plano de partes
    C->>API: POST /videos/:publicId/upload/part-urls
    API-->>C: uma URL assinada por parte
    C->>S3: PUT de cada parte, direto no storage
    C->>API: POST /videos/:publicId/upload/complete
    API->>S3: monta o arquivo
    API->>DB: status processing
    API->>Q: publica o job process-video
    Q->>W: entrega o job
    W->>S3: lê o original com ffprobe e ffmpeg
    W->>S3: grava a thumbnail
    W->>DB: status ready e metadados
    C->>API: GET /videos/:publicId/playback-url
    API-->>C: URL assinada de curta duração
    C->>S3: GET com Range, streaming direto do storage
```

## 🚀 Como rodar

Os dois subprojetos têm stacks Docker **separadas**. Suba primeiro o backend, rode as migrations e depois o frontend.

### 1. Backend (NestJS + PostgreSQL + MinIO + Redis + Mailpit)

```bash
cd nestjs-project

# Cria o arquivo de ambiente (apenas na primeira vez)
cp .env.example .env

# Sobe API, worker de vídeo, banco, storage, Redis e Mailpit
docker compose up -d

# Instala dependências (apenas na primeira vez)
docker compose exec nestjs-api npm install

# Cria o schema do banco (obrigatório — synchronize está desabilitado)
docker compose exec nestjs-api npm run migration:run

# Religa o worker (apenas na primeira vez: ele não sobe antes do npm install)
docker compose up -d video-worker

# Sobe o servidor de desenvolvimento em watch mode
docker compose exec -d nestjs-api npm run start:dev
```

Serviços disponíveis:

| Serviço | URL / Porta |
|---------|-------------|
| API NestJS | http://localhost:3000 |
| Video Worker | sem porta — acompanhe com `docker compose logs -f video-worker` |
| PostgreSQL | `localhost:5432` (db/user/senha: `streamtube`) |
| MinIO (API S3) | http://localhost:9000 |
| MinIO (console) | http://localhost:9001 (usuário `streamtube`, senha `streamtube-secret`) |
| Redis | `localhost:6379` |
| Mailpit (UI de e-mails) | http://localhost:8025 |
| Swagger (opcional) | http://localhost:3000/api/docs — habilite com `SWAGGER_ENABLED=true` |

Os buckets são criados automaticamente quando a API ou o worker sobem. O arquivo `nestjs-project/api.http` traz todas as requisições do fluxo de vídeos.

> **Porta 9000 ocupada?** Defina `MINIO_API_PORT` no `.env` (por exemplo `9100`) e ajuste `S3_PUBLIC_ENDPOINT` para o mesmo endereço (`http://localhost:9100`). As URLs assinadas são geradas para esse endereço, que é o que o navegador usa.

Variáveis de ambiente, solução de problemas e a configuração necessária em AWS S3 estão em [nestjs-project/README.md](./nestjs-project/README.md).

### 2. Frontend (Next.js)

```bash
cd next-frontend

# Garanta que o .env.local existe (veja .env.example)
# API_URL aponta para o backend; SESSION_PASSWORD protege a sessão (iron-session)

docker compose up -d
docker compose exec next-frontend npm install        # apenas na primeira vez
docker compose exec -d next-frontend npm run dev
```

A aplicação ficará disponível em **http://localhost:3001**.

> As stacks são separadas, então o frontend acessa o backend via `host.docker.internal:3000` (configurado em `next-frontend/.env.local` e no `extra_hosts` do compose).

## 🧪 Testes

### Backend (Jest)

```bash
cd nestjs-project
docker compose exec nestjs-api npm test               # unitários + integração
docker compose exec nestjs-api npm run test:e2e       # end-to-end (HTTP via supertest)
docker compose exec nestjs-api npm run test:cov       # cobertura
docker compose exec nestjs-api npx tsc --noEmit       # checagem de tipos
docker compose exec nestjs-api npm run lint           # ESLint
```

Sufixos: `*.spec.ts` (unitário), `*.integration-spec.ts` (integração) e `*.e2e-spec.ts` (end-to-end). As suítes rodam em série (`maxWorkers: 1`), porque compartilham o mesmo banco de testes.

Os testes de integração e E2E usam os serviços reais do Compose — PostgreSQL, MinIO e Redis — com buckets e prefixo de fila exclusivos de teste. Os containers precisam estar no ar.

### Frontend (Vitest + Playwright)

```bash
cd next-frontend
docker compose exec next-frontend npm test            # unitários + integração (Vitest + MSW)
npx playwright test                                   # end-to-end (no host, com dev server em MSW_ENABLED=true)
```

Sufixos: `*.test.ts(x)` (unitário), `*.integration.test.ts(x)` (Route Handlers com MSW), `*.e2e-spec.ts` (Playwright). MSW intercepta as chamadas à API NestJS — os testes nunca batem no backend real.

## ✅ Funcionalidades implementadas

**Fase 01 — Configuração base** e **Fase 02 — Autenticação** estão concluídas (backend + frontend). A **Fase 03 — Upload e Processamento de Vídeos** está concluída no backend; as telas de vídeo entram nas fases seguintes.

### Autenticação (Fase 02)

Fluxo completo de **cadastro → confirmação por e-mail → login → recuperação de senha**, com canal criado automaticamente para cada usuário (a partir do prefixo do e-mail).

Endpoints da API (`nestjs-project`):

| Método & Rota | Descrição |
|---------------|-----------|
| `POST /auth/register` | Cadastro de usuário (cria usuário + canal) |
| `GET /auth/confirm-email?token=` | Confirmação de conta via link do e-mail |
| `POST /auth/resend-confirmation` | Reenvio do e-mail de confirmação |
| `POST /auth/login` | Login (retorna access + refresh token) |
| `POST /auth/refresh` | Rotação de refresh token (com family + grace period) |
| `POST /auth/logout` | Revoga os refresh tokens da sessão |
| `POST /auth/forgot-password` | Solicita e-mail de recuperação de senha |
| `POST /auth/reset-password` | Redefine a senha via token |
| `GET /auth/me` | Dados do usuário autenticado (protegido por JWT) |

Telas e Route Handlers BFF (`next-frontend`):

- `/(auth)/signup`, `/(auth)/login`, `/(auth)/forgot-password` — formulários com React Hook Form + Zod e validação inline.
- `app/api/auth/{signup,login,logout,forgot-password}` — proxy same-origin para a API.

Segurança: senhas com **Argon2**, **JWT** com `JwtAuthGuard` global (opt-out via `@Public()`), **rotação de refresh token** com detecção de reuso, **rate limiting** (`ThrottlerGuard`) nos endpoints de auth, e sessão no navegador via **iron-session** (cookies HTTP-only).

### Upload e processamento de vídeos (Fase 03)

Fluxo completo de **criação do rascunho → upload em partes direto no storage → processamento em segundo plano → reprodução e download**.

Endpoints da API (`nestjs-project`). Todos exigem autenticação e só enxergam vídeos do canal do usuário; um vídeo de outro canal responde `404`.

| Método & Rota | Descrição |
|---------------|-----------|
| `POST /videos` | Cria o vídeo como rascunho e inicia o upload multipart; devolve o plano de partes |
| `GET /videos/:publicId` | Estado atual do vídeo: status, metadados e URL da thumbnail |
| `POST /videos/:publicId/upload/part-urls` | Assina uma URL de upload por parte |
| `GET /videos/:publicId/upload/parts` | Lista as partes já enviadas, para retomar um upload interrompido |
| `POST /videos/:publicId/upload/complete` | Monta o arquivo, confere o tamanho real e enfileira o processamento |
| `DELETE /videos/:publicId/upload` | Cancela o upload e apaga o rascunho |
| `GET /videos/:publicId/playback-url` | URL assinada de curta duração para reprodução (o storage atende requisições `Range`) |
| `GET /videos/:publicId/download-url` | URL assinada que baixa o arquivo com o nome original |

Regras principais:

- **Arquivos grandes sem passar pela API:** upload multipart S3 com URLs pré-assinadas. Limite de 10 GiB por vídeo, em partes de 64 MiB, nos formatos `video/mp4` e `video/webm`.
- **Status do vídeo:** `draft → processing → ready | error`. Cada transição é uma atualização condicional, então requisições repetidas ou jobs duplicados não movem o vídeo duas vezes.
- **Processamento assíncrono:** o worker extrai duração, resolução e codecs com `ffprobe` e gera a thumbnail com `ffmpeg`. Um arquivo que não é um vídeo legível termina em `error` com `failure_reason = INVALID_MEDIA`.
- **URL única:** cada vídeo tem um `public_id` aleatório de 11 caracteres; as rotas nunca expõem o id interno.
- **Entrega:** reprodução e download por URLs assinadas de curta duração; thumbnails em bucket público.

Limitações conhecidas desta fase estão descritas no [PR #4](https://github.com/Lucassamuel97/mba-ia-greenfield-project/pull/4).

## 🤖 Desenvolvimento com IA

O projeto é construído com o [Claude Code](https://claude.com/claude-code), seguindo um pipeline em que as decisões vêm antes do código e cada etapa gera um artefato versionado:

```
/research → /plan-context → /plan-validate ⇄ /plan-resolve → /plan-build → /plan-test-specs → /implement
```

| Etapa | O que produz |
|-------|--------------|
| `/research` | Documento de decisões técnicas, com opções e recomendação (`docs/decisions/`) |
| `/plan-context` | `context.md`: escopo, decisões e o que foi herdado das fases anteriores |
| `/plan-validate` ⇄ `/plan-resolve` | `validation.md`: o planejamento só segue quando o veredito é `clean` |
| `/plan-build` | O plano da fase, com especificações técnicas e passos de implementação (SIs) |
| `/plan-test-specs` | Cenários dos testes E2E (`nestjs-project/specs/`) |
| `/implement` | Código e testes, um SI por vez, com o andamento em `progress.md` |

A explicação completa — o que cada comando e skill faz, por que a ordem importa e como a Fase 03 passou por cada etapa — está na **[Wiki: Fluxo de desenvolvimento com IA](https://github.com/Lucassamuel97/mba-ia-greenfield-project/wiki/Fluxo-de-desenvolvimento-com-IA)**.

As skills, regras e sub-agentes ficam em `.claude/`, e as instruções para a IA em `CLAUDE.md` (raiz) e `nestjs-project/CLAUDE.md`.

## 🛠️ Estrutura do Projeto

```
green-field-ia-project/
├── .claude/                             # Skills, regras e sub-agentes do Claude Code
├── docs/
│   ├── project-plan.md                  # Planejamento geral do projeto
│   ├── decisions/                       # Decisões técnicas por fase e por tarefa
│   ├── phases/                          # Planos e implementação por fase
│   │   ├── phase-01-configuracao-base/
│   │   ├── phase-02-auth/               # Auth (backend)
│   │   ├── phase-02-auth-frontend/      # Auth (frontend)
│   │   └── phase-03-videos/             # Upload e processamento de vídeos
│   ├── tasks/                           # Planos de tarefas avulsas
│   └── diagrams/
│       └── software-arch.mermaid        # Diagrama de arquitetura (C4)
├── nestjs-project/                      # Backend API (NestJS 11)
│   ├── src/
│   │   ├── auth/                        # Cadastro, login, JWT, refresh, reset de senha
│   │   ├── users/                       # Entidade e serviço de usuários
│   │   ├── channels/                    # Canal 1:1 por usuário (nickname do e-mail)
│   │   ├── videos/                      # Rotas, serviço e entidade de vídeos
│   │   │   └── processing/              # Fila: produtor (API) e consumidor (worker)
│   │   ├── storage/                     # Clientes S3, multipart, URLs assinadas e buckets
│   │   ├── media/                       # Wrappers de ffprobe e ffmpeg
│   │   ├── mail/                        # Envio de e-mails (templates Handlebars)
│   │   ├── common/                      # Filtros, pipes e exceptions de domínio
│   │   ├── config/                      # Configs namespaced (Joi)
│   │   ├── database/                    # data-source, migrations e seeds
│   │   ├── main.ts                      # Entrypoint da API
│   │   └── worker.ts                    # Entrypoint do worker de vídeo
│   ├── specs/                           # Cenários dos testes e2e (*.plan.md)
│   ├── test/                            # Testes e2e
│   ├── api.http                         # Requisições prontas do fluxo de vídeos
│   ├── openapi.json                     # Contrato da API exportado
│   ├── compose.yaml                     # Docker Compose (API, worker, PostgreSQL, MinIO, Redis, Mailpit)
│   └── Dockerfile.dev                   # Imagem de desenvolvimento (inclui FFmpeg)
├── next-frontend/                       # Frontend (Next.js 16, App Router)
│   ├── app/                             # Rotas, layouts, páginas e Route Handlers BFF
│   ├── components/                      # Componentes de auth, UI (shadcn) e ícones
│   ├── lib/                             # env, api (openapi-fetch), auth/session
│   ├── mocks/                           # MSW (handlers + server)
│   ├── tests/                           # E2E (Playwright)
│   ├── compose.yaml                     # Docker Compose (dev server)
│   └── Dockerfile.dev
├── CLAUDE.md                            # Instruções para IA
├── FC Tube.fig                          # Design system do projeto (Figma)
├── whiteboard.png                       # Quadro branco do projeto
└── README.md
```

## 📚 Fases do Projeto

| Fase | Descrição | Status |
|------|-----------|--------|
| **01** | Configuração Base do Projeto | ✅ Concluída |
| **02** | Cadastro, Login e Gerenciamento de Conta | ✅ Concluída |
| **03** | Upload e Processamento de Vídeos | ✅ Concluída (backend) |
| **04** | Gerenciamento de Vídeos e Canal | ⏳ Planejada |
| **05** | Página de Visualização do Vídeo | ⏳ Planejada |
| **06** | Interações Sociais (Likes, Comentários, Inscrições) | ⏳ Planejada |
| **07** | Página Inicial, Busca e Finalização | ⏳ Planejada |

Detalhes completos em `docs/project-plan.md`.

## 📖 Stack Tecnológica

| Camada | Tecnologia |
|--------|------------|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, shadcn/ui, React Hook Form + Zod, iron-session, openapi-fetch |
| Backend | NestJS 11, TypeScript, TypeORM, JWT, Argon2, Mailer (Handlebars) |
| Banco de Dados | PostgreSQL 17 |
| Object Storage | S3 (MinIO em desenvolvimento), AWS SDK for JavaScript v3 |
| Fila | BullMQ sobre Redis 7.4 |
| Processamento de vídeo | FFmpeg e ffprobe |
| E-mail (dev) | Mailpit |
| Containerização | Docker, Docker Compose |
| Testes | Jest, Supertest (backend); Vitest, MSW, Playwright (frontend) |
| Qualidade | ESLint, Prettier |
</content>
