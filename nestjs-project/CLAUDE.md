# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **Object storage (MinIO):** `curl -s -o /dev/null -w '%{http_code}' http://localhost:9000/minio/health/live` — expect `200` (use the port in `MINIO_API_PORT` if you changed it)

`docker compose up -d` also starts `video-worker`, the process that consumes the video processing queue. It is not the HTTP server: it publishes no port and only processes uploaded videos. On a fresh clone it exits until `npm install` has run, so start it again afterwards with `docker compose up -d video-worker`.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — video processing worker (same image and code as the API, started through `src/worker.ts`), no port
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP capture for development and tests, SMTP port `1025`, web UI port `8025`
- `minio` — S3-compatible object storage, API port `9000` and console port `9001` (host ports configurable with `MINIO_API_PORT` and `MINIO_CONSOLE_PORT`), user `streamtube`, password `streamtube-secret`
- `redis` — Redis 7.4, port `6379`, backs the BullMQ queue

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker:dev                 # Video worker with hot-reload (what the video-worker service runs)
npm run start:worker                     # Video worker without watch mode
npm run migration:run                    # Apply pending migrations
npm run openapi:export                   # Regenerate openapi.json, the committed API contract

npm test                                 # Unit + integration tests (serial via maxWorkers: 1)
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (serial via maxWorkers: 1)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database, so they **must** run serially. Both Jest configs (`package.json` → `jest` and `test/jest-e2e.json`) set `"maxWorkers": 1`, so the plain commands are already serial:

```bash
docker compose exec nestjs-api npm test
docker compose exec nestjs-api npm run test:e2e
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently. Do not remove `maxWorkers: 1` or override it with `--maxWorkers`/`-w` > 1.

Suites that reset schema state (e.g., `migrations.integration-spec.ts`) must leave the DB re-runnable: drop the enum types owned by the tables they reset (they survive `DROP TABLE`), by name and without `CASCADE` — never every enum in the schema, since `DROP TYPE ... CASCADE` silently removes the columns of other tables that use the type — and close the `DataSource` in a `finally` so a failure cannot leave an open pool that keeps Jest from exiting.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `start:worker`, `start:worker:dev`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- The project builds two processes from the same code: the API (`src/main.ts` → `AppModule`) and the video worker (`src/worker.ts` → `WorkerModule`, no HTTP server). Both get configuration, database and queue connection from `src/config/root-modules.ts`

## Videos: upload, processing and delivery

Phase 03. Decisions are in `docs/decisions/technical-decisions-phase-03-videos.md`; the plan, with the full API contracts, is in `docs/phases/phase-03-videos/phase-03-videos.md`.

### Modules

| Path | Responsibility |
|---|---|
| `src/videos/` | `VideosModule`: controller, `VideosService`, DTOs and the `Video` entity |
| `src/videos/processing/` | The queue. `VideoProcessingQueueModule` (producer, imported by the API) and `VideoProcessingWorkerModule` (`VideoProcessor` and `VideoProcessingService`, imported only by the worker) |
| `src/storage/` | `StorageModule`: the two S3 clients, `StorageService` (multipart upload, signed URLs, objects) and `StorageBootstrapService` (creates the buckets at startup) |
| `src/media/` | `MediaModule`: `FfprobeService` and `FfmpegService`, typed wrappers around the system binaries |
| `src/config/` | `storage.config.ts`, `queue.config.ts`, `videos.config.ts` and their validation in `env.validation.ts` |
| `src/worker.ts`, `src/worker.module.ts` | Entrypoint and root module of the worker process |

Never import `VideoProcessingWorkerModule` into `AppModule`: that would make the API process videos. The API only publishes jobs.

### Endpoints

All routes require authentication (global JWT guard) and act only on videos of the caller's channel. A video of another channel answers `404 VIDEO_NOT_FOUND`, exactly like one that does not exist.

| Route | Purpose |
|---|---|
| `POST /videos` | Creates the draft and starts the multipart upload; returns the upload plan (part size and part count) |
| `GET /videos/:publicId` | Current state of the video: status, metadata, thumbnail URL |
| `POST /videos/:publicId/upload/part-urls` | Signs one upload URL per requested part number (at most 160 per request) |
| `GET /videos/:publicId/upload/parts` | Parts already stored, to resume an interrupted upload |
| `POST /videos/:publicId/upload/complete` | Assembles the parts, checks the real size, moves the video to `processing` and publishes the job. Safe to repeat |
| `DELETE /videos/:publicId/upload` | Cancels the upload and deletes the draft |
| `GET /videos/:publicId/playback-url` | Short-lived signed URL to play the video (the storage server answers `Range` requests) |
| `GET /videos/:publicId/download-url` | Short-lived signed URL that downloads the file under its original name |

Domain errors (`src/common/exceptions/domain.exception.ts`): `VIDEO_NOT_FOUND` (404), `UPLOAD_NOT_IN_PROGRESS` (409), `VIDEO_NOT_READY` (409), `UNSUPPORTED_VIDEO_TYPE` (422), `VIDEO_TOO_LARGE` (422) and `INVALID_UPLOAD_PARTS` (422).

The global rate limit from the auth phase (10 requests per minute per route and client) also applies to these routes.

### Rules of the upload flow

- **The file never passes through the API.** The client sends each part with `PUT` to a signed URL and keeps the `ETag` of each response; the API only creates, signs, completes or cancels.
- **Limits** come from `videos.config.ts`: `VIDEO_MAX_SIZE_BYTES` (default 10 GiB) and `VIDEO_UPLOAD_PART_SIZE_BYTES` (default 64 MiB, minimum 5 MiB). Accepted content types are in `src/videos/videos.constants.ts`: `video/mp4` and `video/webm`.
- **Declare, then verify.** `POST /videos` checks the declared size; completion sums the parts really stored and rejects an upload above the limit.
- **Status** is one linear enum, `VideoStatus`: `draft → processing → ready | error`. Every transition is a conditional `UPDATE ... WHERE status = <expected>`, so concurrent requests or repeated jobs cannot move a video twice.
- **Public id:** `generatePublicId()` returns 11 URL-safe characters; uniqueness is enforced by the unique index on `videos.public_id`, with retries inside savepoints.

### Storage

- **Two buckets:** `S3_BUCKET_VIDEOS` (private, originals) and `S3_BUCKET_THUMBNAILS` (public read, so thumbnail URLs are stable and unsigned).
- **Object keys** use the internal video id, never the public id: `{videoId}/original` and `{videoId}/thumbnail.jpg` (`src/storage/storage.constants.ts`).
- **Two S3 clients, one server.** `S3_INTERNAL_CLIENT` uses `S3_ENDPOINT` (the Compose service name) and sends every request the API and the worker make. `S3_PUBLIC_CLIENT` uses `S3_PUBLIC_ENDPOINT` and never sends a request: it only signs URLs for the browser, because the host is part of the signature. `StorageService` is the only place that chooses which client signs.
- **Bootstrap:** the buckets and the public-read policy are created when the API or the worker starts. Nothing has to be set up by hand in MinIO.
- **Abandoned uploads:** MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle rule, so its own cleanup discards unfinished uploads after 7 days (`MINIO_API_STALE_UPLOADS_EXPIRY` in `compose.yaml`). The draft row stays; listing its parts then answers `409 UPLOAD_NOT_IN_PROGRESS`.

### Queue and worker

- **Queue:** BullMQ on Redis. Queue `video-processing`, job `process-video`, payload `{ videoId }` (`src/videos/processing/video-processing.constants.ts`).
- **Idempotent publish:** the job id is the video id, so publishing again while the job exists adds nothing.
- **Retries:** 3 attempts with exponential backoff starting at 5 s. A file that is not a readable video fails at once with `failure_reason = INVALID_MEDIA`; any other failure that exhausts the attempts ends with `PROCESSING_FAILED`.
- **What the worker does:** signs an internal URL for the original, runs `ffprobe` and `ffmpeg` directly against that URL (the file is not downloaded), stores the thumbnail (the frame at 10% of the duration) and moves the video to `ready` with its metadata.
- **Media tools** are the system `ffprobe` and `ffmpeg`, installed in `Dockerfile.dev` and run with `spawn` without a shell (`src/media/process-runner.ts`), with timeouts of 60 s and 120 s.
- **`WorkerModule` entities:** the connection uses `autoLoadEntities`, so the worker registers `Channel` and `User` by hand because `Video` relates to them. A new relation from those entities must be added there, or the worker fails to start.
- With the worker stopped, completed uploads stay in `processing` and are processed when it comes back.

### Testing

Storage and queue are tested against the real MinIO and Redis from Compose, never mocked (see the `testing-guide-nestjs-project` skill).

- `src/test/storage.ts` — test-only buckets (`streamtube-test-videos`, `streamtube-test-thumbnails`), `createTestStorageConfig` and `removeTestBuckets`
- `src/test/queue.ts` — queue prefix `streamtube-test`, `createTestQueueRootModule` and `emptyTestQueue`
- `src/test/media.ts` — generates small real videos with `ffmpeg` (`generateTestVideo`)
- `src/test/video-processing.ts` — a video in `processing` with its original in storage, for the worker tests
- `test/support/video-test-app.ts` — boots the application for the video e2e suites with the test buckets and queue prefix, and registers a user through the real flow

Tests must use these helpers so they never touch the development buckets or the development queue. Scenarios for the e2e suites are specified in `specs/videos-*.plan.md`.

After changing a route or a DTO, run `npm run openapi:export`: an integration test compares the committed `openapi.json` with what the application exports.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
