---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-11-30
scope_description: "Backend foundation for video upload and processing: local S3-compatible storage server and client, bucket/key layout, presigned-URL endpoint topology under Docker, resumable upload protocol for files up to 10GB, upload limits, queue technology, worker topology, processing trigger and failure policy, video status model, FFmpeg/ffprobe integration, thumbnail policy, unique video URL identifier, streaming/download delivery and access policy, and the test strategy for the new infrastructure."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — primary subproject. Receives the videos module, the storage and queue integrations, the video worker entrypoint, the `videos` migration, and the new Compose services (object storage, queue broker, worker). All 18 TDs below land here.
- `next-frontend/` — **no open decision in this document.** The Phase 03 capability list has no screen bullet, and the upload/player UI is out of scope for this phase (the player belongs to Fase 05). The two `Cross-layer` TDs (TD-05 upload protocol, TD-16 media delivery) fix the contract a future frontend slice will consume; they do not require frontend work now.

> Cross-doc anchors (already decided — NOT reopened here):
> - **Config system:** `phase-01-configuracao-base/TD-01..TD-04` — `@nestjs/config`, Joi env schema, one `registerAs` namespace per domain. Storage and queue settings follow as new namespaces plus Joi keys; no TD needed.
> - **Auth:** `phase-02-auth/TD-02` — global custom JWT guard, `@Public()` opt-out. Video endpoints are protected by default.
> - **Validation and errors:** `phase-02-auth/TD-06` (class-validator DTOs) and `phase-02-auth/TD-07` (`{ statusCode, error, message }` envelope via `DomainException`). New video errors extend the same catalog.
> - **OpenAPI:** `openapi-docs-nestjs/TD-01..TD-02` — new endpoints are documented through the Swagger plugin and `openapi.json` is re-exported.
> - **Strict BFF:** `next-frontend-config-base/TD-03` — the browser never calls NestJS directly; that TD already anticipates presigned object-storage URLs for video payloads.
> - **Architecture diagram** (`docs/diagrams/software-arch.mermaid`): the Video Worker is its own container that reads/saves object storage and updates the database; the frontend streams from object storage directly; the queue is "TBD".
>
> Facts verified on 2026-11-30 (npm registry, Docker Hub API, `docker manifest inspect`, Context7 docs):
> - Installed: NestJS 11.1.16 (CommonJS output, `module: nodenext`), TypeORM 0.3.28, Jest 30 + ts-jest 29, dev image `node:25.6.0-slim`.
> - `@nestjs/bullmq`: 11.0.5 is the CommonJS line for Nest 10/11; 12.x is ESM (`type: module`). `bullmq` latest is 6.7.10 (Redis client and `pg` are optional peers).
> - ESM-only packages (`type: module`): `@tus/server` 2.4.7, `@tus/s3-store` 2.1.0, `pg-boss` 12.40.0, `nanoid` 5.x/6.x. Using them from this CommonJS project relies on Node's `require(esm)` and needs a transform exception in the ts-jest setup — an interop risk, not a blocker.
> - `fluent-ffmpeg` is deprecated on npm ("Package no longer supported") and its repository is archived.
> - The official MinIO community images are gone: Docker Hub returns "object not found" for `minio/minio` and `minio/mc`, and `quay.io/minio/minio:latest` is not pullable. Upstream stopped publishing images in October 2025 and archived the repository in 2026. `cgr.dev/chainguard/minio:latest` and `rustfs/rustfs:1.0.7` are pullable.

---

## TD-01: Local S3-Compatible Storage Server

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage API is not an open choice — the project targets S3, with a compatible server in Docker for development. What changed is availability: the project docs and the phase brief name MinIO, but MinIO's official community images can no longer be pulled (see verified facts). The Compose stack needs an image that actually exists. Production stays on real S3 either way, so this choice affects development and tests only.

**Options:**

### Option A: MinIO through the Chainguard image
- `cgr.dev/chainguard/minio` (and `minio-client` for `mc`), a free rebuild of the last MinIO community source.
- **Pros:** Same server the architecture diagram, `CLAUDE.md` and the phase brief name — no documentation divergence. Mature S3 behavior for multipart, presigned URLs, Range and lifecycle rules.
- **Cons:** The free tier publishes only `latest` (version pinning is a paid feature), so reproducibility depends on pinning a digest. Upstream is archived: no new features and no committed security fixes. The image comes from a third-party registry.

### Option B: RustFS
- `rustfs/rustfs` (1.0 GA since September 2026, Apache-2.0), an actively developed S3-compatible server with the same port layout (9000 API, 9001 console).
- **Pros:** Maintained and released regularly, with pinned semver tags on Docker Hub. Its docs list multipart upload, presigned GET/PUT, CORS, lifecycle and bucket notifications.
- **Cons:** Young project; compatibility is validated against a subset of the ceph S3 test suite, and its docs flag multipart listing/part-lookup edge cases outside the default compatibility gate — the exact calls TD-05 relies on for resume. Presigned `UploadPart` is not explicitly documented and must be proven by integration tests. Diverges from the "MinIO" wording in project docs.

**Recommendation:** **Option A (MinIO through the Chainguard image)** — it keeps the documented architecture and the phase brief intact, and the unmaintained-upstream risk is confined to a development-only dependency because production uses real S3. Pin the image by digest. All code talks plain S3 API (TD-02), so Option B remains a drop-in swap if the Chainguard image stops being free. Garage and SeaweedFS are also published actively but were not evaluated in depth: neither is named by the project docs nor offers an advantage here over Option B.

**Decision:** A (MinIO through the Chainguard image)

---

## TD-02: S3 Client Library

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API and the worker both need an S3 client: bucket operations, multipart orchestration, and presigning of upload and download URLs. The library must work against the local server (TD-01) and against AWS S3 in production without code changes.

**Options:**

### Option A: AWS SDK for JavaScript v3
- `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (3.1181.0, CommonJS build, Node ≥ 20). Any command can be presigned, including `UploadPartCommand`.
- **Pros:** First-party S3 semantics — production needs only a different endpoint and credentials. Works against S3-compatible servers with `endpoint` + `forcePathStyle`. Modular packages, fully typed commands.
- **Cons:** Large dependency tree and a verbose command API. Its default `requestChecksumCalculation: WHEN_SUPPORTED` adds CRC32 checksums that S3-compatible servers and presigned browser uploads can reject; it must be set to `WHEN_REQUIRED` (aws-sdk-js-v3 issue #6810).

### Option B: MinIO JavaScript client
- `minio` (8.0.7), a smaller client with helpers such as `presignedPutObject` and `presignedGetObject`.
- **Pros:** Compact API for whole-object operations. Fewer dependencies.
- **Cons:** Its documented surface centers on whole-object helpers; the per-part presigning and multipart primitives TD-05 needs are not part of it. Maintained by the vendor that just wound down its community edition. Ties code vocabulary to MinIO although production is AWS S3.

**Recommendation:** **Option A (AWS SDK v3)** — presigned multipart is a first-class, documented flow, and the same code runs unchanged against AWS S3. The checksum default is a one-line client setting.

**Decision:** A (AWS SDK v3)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-03: Bucket and Object-Key Layout

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Bucket names and key patterns are shared by the API, the worker, the Joi env schema, `.env.example` and the storage bootstrap. Originals and thumbnails have different access profiles: originals are large and access-controlled; thumbnails are small and will be shown in listings (Fases 04 and 07). In every option the key uses the video's internal UUID, never the public URL identifier (TD-15).

**Options:**

### Option A: Single private bucket, one prefix per video
- `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg` in one bucket; every read goes through a presigned URL.
- **Pros:** One bucket and one env key. Deleting a video is deleting a prefix. Nothing is publicly readable.
- **Cons:** Thumbnails need signing too — a listing page signs one URL per item, and expiring URLs defeat browser/CDN caching.

### Option B: Two buckets by access profile
- A private bucket for originals (presigned access only) and a public-read bucket for thumbnails (stable anonymous URLs).
- **Pros:** Thumbnails get stable, cacheable URLs with no per-item signing. Each bucket has its own lifecycle and CORS policy.
- **Cons:** Two buckets and two env keys to provision. The public-read policy must be applied at bootstrap. A draft's thumbnail is fetchable by anyone who knows its key (UUID keys are unguessable in practice).

### Option C: Three buckets by lifecycle stage
- An `uploads` bucket for incoming files; the worker validates and copies to a `videos` bucket; thumbnails in a third.
- **Pros:** Unvalidated uploads never share a namespace with servable media. Expiry rules apply to a whole bucket.
- **Cons:** A server-side copy of up to 10GB per video (objects over 5GB need a multipart copy). Slower processing and more moving parts.

**Recommendation:** **Option B (two buckets by access profile)** — it matches the plan's own split ("vídeos e thumbnails") and avoids signing a URL per thumbnail in the listing phases. Option A is the stricter choice if no object may ever be public.

**Decision:** B (two buckets by access profile)

---

## TD-04: Storage Endpoint Topology for Presigned URLs under Docker

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** SigV4 signatures include the host. Inside Compose the API and worker must reach storage by service name (root `CLAUDE.md`, Docker Networking), but presigned URLs are consumed from outside the Compose network. A URL signed for the service name is unreachable from the host; one signed for `localhost` is unreachable from containers — including the tests, which run inside `nestjs-api`. Depends on TD-02.

**Options:**

### Option A: Dual endpoint configuration
- `S3_ENDPOINT` (Compose service name) for server-side calls, and `S3_PUBLIC_ENDPOINT` used only to sign client-facing URLs.
- **Pros:** Explicit, and it mirrors production (internal endpoint versus public or CDN domain). Signing is an offline computation, so the public host does not need to be reachable from the API.
- **Cons:** Two env keys and two client instances; signing with the wrong one produces URLs that fail only at use time. Tests running inside the container must point the public endpoint at the internal one.

### Option B: One hostname resolvable everywhere
- A Compose network alias (for example `s3.streamtube.local`) that the host also resolves through an `/etc/hosts` entry; one endpoint key, one client.
- **Pros:** URLs are identical inside and outside containers. Tests need no override.
- **Cons:** Every developer and CI machine needs host-level DNS setup. It does not resemble production.

**Recommendation:** **Option A (dual endpoint configuration)** — it needs no host setup and matches how production separates internal and public storage addresses. The storage service must be the single place that picks the signing client.

**Decision:** A (dual endpoint configuration)

---

## TD-05: Upload Protocol for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** A single S3 `PUT` is capped at 5GB, so one presigned upload cannot carry 10GB. The project plan requires resuming after a connection failure, and the phase brief forbids holding the API during the transfer. Both sides are affected: the backend defines the handshake endpoints, the client implements the transfer. Under Strict BFF, anything that streams through NestJS also streams through the Next.js BFF. Depends on TD-01 and TD-02.

**Options:**

### Option A: S3 multipart upload with presigned part URLs
- `POST /videos` creates the draft row and the multipart upload; the client asks the API for presigned `UploadPart` URLs and sends parts straight to storage, in parallel. Resume asks the API which parts exist (`ListParts`); a `complete` call makes the API finish the multipart upload.
- **Backend:** initiate, sign-parts, list-parts, complete and abort endpoints; no video bytes pass through it. **Frontend:** chunking, parallelism, retry and resume are client code (Uppy's S3 plugin speaks this endpoint shape).
- **Pros:** No media bytes through the API or the BFF. Per-part resume. No new server component. Matches the diagram's direct client-to-storage path.
- **Cons:** A project-specific protocol with five endpoints. Abandoned uploads leave invisible parts that must be aborted. Browser clients need CORS configured on the storage server.

### Option B: tus protocol embedded in the API
- `@tus/server` + `@tus/s3-store` mounted on Express; the client sends chunks to the API, which streams them into an S3 multipart upload.
- **Backend:** one mounted handler plus `onUploadCreate`/`onUploadFinish` hooks. **Frontend:** a standard tus client handles resume.
- **Pros:** Open standard with mature clients; resume is defined by the spec. No presigning and no storage CORS.
- **Cons:** All 10GB flow through the Node process, and through the BFF under Strict BFF — the pattern the phase brief warns against, even when streamed. Both packages are ESM-only inside a CommonJS project. The route must bypass body parsing.

### Option C: tus through a dedicated `tusd` container
- The reference tus server (`tusproject/tusd`) runs as its own Compose service with an S3 backend and calls the API through HTTP hooks (pre-create, post-finish).
- **Backend:** hook endpoints that authorize and create the draft, then trigger processing. **Frontend:** a standard tus client pointed at a second public origin.
- **Pros:** Standard protocol and no bytes through Node.
- **Cons:** A new public service absent from the architecture diagram. Authentication must be bridged through hooks. Bytes are still relayed (client → tusd → storage) and tusd writes its own `.info` objects into the bucket.

**Recommendation:** **Option A (S3 multipart with presigned part URLs)** — it is the only option where video bytes touch neither NestJS nor the BFF, it adds no service, and it follows the diagram's direct frontend-to-storage path. The cost is a custom client-side transfer loop. Abandoned uploads are handled by the abort endpoint plus an `AbortIncompleteMultipartUpload` lifecycle rule on the bucket.

**Decision:** A (S3 multipart with presigned part URLs)

**Revisions:**
- 2026-12-01 — Draft contents at creation fixed: `POST /videos` stores the original filename and a title seeded from it (extension removed); description, category, visibility and custom thumbnail stay with Fase 04, which also adds title editing. Rationale: resolves AMB-1 of the Phase 03 validation (the fields of the pre-registered draft were unspecified).
- 2026-12-01 — Abandoned-upload lifecycle fixed: the abort endpoint cancels the multipart upload and deletes the draft row; uploads abandoned without an abort lose their parts through the `AbortIncompleteMultipartUpload` lifecycle rule and their draft rows stay, with no scheduled cleanup in Phase 03. Rationale: resolves AMB-2 of the Phase 03 validation (the fate of the draft row was unspecified).
- 2026-12-09 — Abandoned-upload cleanup mechanism changed for the local server: MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle action through `PutBucketLifecycle` (documented in its S3 API compatibility page and confirmed against the Compose server, which answers `400 InvalidArgument`), so the application no longer sends a lifecycle rule at bootstrap. Locally, parts of abandoned uploads are discarded by MinIO's own stale-upload cleanup, set to 7 days through `MINIO_API_STALE_UPLOADS_EXPIRY` in `compose.yaml`. On AWS S3 the `AbortIncompleteMultipartUpload` rule is bucket configuration provisioned outside the application and documented in the README. Draft rows still stay, as before. Rationale: found while implementing SI-03.3; the decided mechanism cannot run on the server decided in TD-01.
- 2026-12-12 — Discarded-upload behavior fixed: for a draft whose multipart upload the storage already discarded, listing the uploaded parts answers `409 UPLOAD_NOT_IN_PROGRESS`, completing the upload answers `422 INVALID_UPLOAD_PARTS`, issuing part URLs signs them without consulting storage (the `PUT` then fails at the storage server), and the abort endpoint deletes the draft row; the draft is not resumed with a new multipart upload. Rationale: resolves AMB-5 of the Phase 03 validation (the outcome of the upload operations for such a draft was unspecified); it records the behavior already implemented, with no code change.

---

## TD-06: Upload Limits and Validation Policy

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** With direct-to-storage uploads (TD-05, Option A) the API never sees the bytes, so "up to 10GB" and "is a video" cannot be enforced by a request body limit. S3 multipart allows 10,000 parts of 5 MiB to 5 GiB each, so a client could send far more than it declared. Depends on TD-05.

**Options:**

### Option A: Declare, then verify on completion
- The client declares size and content type at initiate; the API rejects oversize or non-allowlisted types immediately. On `complete`, the API compares the real stored size with the limit before finishing. Whether the file is really a video is decided by `ffprobe` in the worker.
- **Pros:** Rejects honest mistakes before any transfer. Closes the declared-versus-actual gap without reading the file. Reuses the worker's probe instead of duplicating it.
- **Cons:** An oversize upload is only caught after its parts were transferred. Fake "videos" consume a worker job before failing.

### Option B: Declaration only
- Validate the declared size and type at initiate and trust them afterwards.
- **Pros:** Simplest; no extra storage call on completion.
- **Cons:** The 10GB limit is not actually enforced — a client can declare 1GB and upload 50GB.

### Option C: Verify on completion plus content sniffing in the API
- Option A, plus the API reads the first bytes of the object and checks container signatures before enqueueing.
- **Pros:** Non-video files never reach the queue.
- **Cons:** Duplicates what `ffprobe` does more reliably. Adds storage reads to a request path.

**Recommendation:** **Option A (declare, then verify on completion)** — it enforces the limit for real and leaves media validation to the one component that can do it properly. Proposed values, to be confirmed in planning: 10 GiB maximum, a fixed part size chosen by the API (64 MiB gives 160 parts at the maximum), and a content-type allowlist. Because TD-16 serves the original file, the allowlist decides which uploads can actually be played in a browser.

**Decision:** A (declare, then verify on completion)

**Revisions:**
- 2026-12-09 — Upload limit values confirmed: maximum size 10 GiB (10 × 1024³ = 10,737,418,240 bytes), fixed part size 64 MiB (160 parts at the maximum), content-type allowlist `video/mp4` and `video/webm`. Rationale: resolves AMB-4 of the Phase 03 validation (the values were only proposed and the allowlist had no members); MP4 and WebM are the containers browsers play natively, which matters because TD-16 serves the original file.

---

## TD-07: Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the message queue as "TBD"; this is the main open stack decision of the phase. The API publishes one job per uploaded video; the worker consumes it. The phase needs retries, deduplication and recovery from a crashed worker, and the acceptance criteria require a queue running in Compose.

**Options:**

### Option A: BullMQ on Redis
- `bullmq` 6.x with `@nestjs/bullmq` 11.0.5 and a Redis client, plus a `redis` Compose service.
- **Pros:** The job queue the project's own `nestjs-best-practices` skill and testing guide already assume. Retries with backoff, deduplication by job id, stalled-job recovery and `@Processor`/`WorkerHost` integration are built in. A distinct `redis` container matches the diagram's separate queue box.
- **Cons:** A new stateful service to run and configure. Jobs live outside PostgreSQL, so enqueueing cannot share a transaction with the status update (see TD-09).

### Option B: BullMQ on its PostgreSQL backend
- The same library and NestJS module with `createPostgresBackend` (BullMQ ≥ 6.0, exposed as `backendFactory` in `@nestjs/bullmq`); jobs are stored in the existing `db`.
- **Pros:** No new container. Same API as Option A, so moving to Redis later is a configuration change.
- **Cons:** The backend was released in July 2026 and has little production history. No dedicated queue service appears in Compose, which sits awkwardly with the diagram and the acceptance wording. Its tables live outside the TypeORM migrations.

### Option C: RabbitMQ
- `rabbitmq` Compose service with the NestJS RMQ transport (`@nestjs/microservices` 11.x, `amqplib`).
- **Pros:** A real message broker with dead-letter exchanges and a management UI. Consumers can be written in any language.
- **Cons:** A broker, not a job queue: retry with backoff, deduplication and job state must be hand-built. The transport defaults to `noAck: true`, which loses messages on a crash unless reconfigured. The worker becomes a Nest microservice with a different programming model.

### Option D: pg-boss
- A PostgreSQL job queue (`pg-boss` 12.x) using `SKIP LOCKED`.
- **Pros:** No new container. Retries, backoff, dead-letter queues and singleton keys.
- **Cons:** ESM-only in a CommonJS project. No official NestJS module. Its transactional-enqueue adapters cover Knex, Kysely, Drizzle and Prisma — not TypeORM. Same "no queue container" concern as Option B.

**Recommendation:** **Option A (BullMQ on Redis)** — the phase needs job semantics (retry, backoff, deduplication, stall recovery) rather than message routing, and BullMQ provides them with first-class NestJS integration that the project's skills already document. The cost is one more Compose service. Option B is the alternative if avoiding Redis matters more than maturity; the application code would be the same.

**Decision:** A (BullMQ on Redis)
**Libraries:** bullmq, @nestjs/bullmq

---

## TD-08: Worker Runtime Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The architecture diagram and the acceptance criteria require the worker as its own container, so running the processor inside the API process is excluded. The open question is where the worker's code lives and how it is built. Depends on TD-07.

**Options:**

### Option A: Second entrypoint in the same NestJS project
- A worker bootstrap built with `NestFactory.createApplicationContext` (no HTTP server), run as a separate Compose service from the same codebase and image.
- **Pros:** Reuses entities, config namespaces, the storage service and domain exceptions. One `package.json`, one lint/tsc/Jest run — the Definition of Done is unchanged. NestJS documents this pattern for worker processes.
- **Cons:** API and worker share a dependency tree and an image that now carries FFmpeg. Module boundaries need discipline so the API never registers the processor and the worker never loads HTTP-only providers.

### Option B: Nest CLI monorepo mode
- Restructure `nestjs-project/` into `apps/api`, `apps/worker` and shared `libs/`.
- **Pros:** Explicit application boundaries and per-app build output.
- **Cons:** Moves the whole existing `src/` tree, touching Jest config, `nest-cli.json`, migration scripts, the Dockerfile and the path globs in `.claude/rules/` — a large structural diff mixed into a feature phase, against the Scope Limits rule.

### Option C: Separate subproject at the repo root
- A standalone `video-worker/` with its own `package.json` and Dockerfile, using plain BullMQ.
- **Pros:** Lean image and process; mirrors the diagram's container boundary exactly.
- **Cons:** Duplicates schema knowledge, config validation and the storage client. A second toolchain to lint, type-check and test. Project rules and skills only target `nestjs-project/`.

**Recommendation:** **Option A (second entrypoint in the same project)** — the worker needs the same entities, configuration and storage code as the API, and a separate process and container still satisfy the diagram. One shared development image with FFmpeg also lets the worker's tests run inside `nestjs-api`, where `nestjs-project/CLAUDE.md` requires all tests to run.

**Decision:** A (second entrypoint in the same project)

---

## TD-09: Processing Trigger and Enqueue Consistency

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Processing must start automatically when an upload finishes. With TD-05 Option A the object exists only after the API completes the multipart upload, so the API is in the loop at that moment. The remaining risk is a dual write: the database says "processing" but no job exists, or the reverse. Depends on TD-05 and TD-07.

**Options:**

### Option A: Enqueue from the completion use case, idempotently
- The `complete` endpoint finishes the multipart upload, updates the status and adds a job whose id is the video id. The endpoint is safe to repeat: a retry re-adds the same job id and changes nothing.
- **Pros:** No extra infrastructure. A failed enqueue surfaces as a failed request the client retries.
- **Cons:** A crash between the two writes can leave a video marked as processing with no job; nothing repairs it automatically.

### Option B: Transactional outbox
- The status update and an outbox row are written in one database transaction; a relay publishes outbox rows to the queue.
- **Pros:** No lost jobs — the two writes are atomic.
- **Cons:** A new table, a relay loop and their tests, for a single event type. The consumer must be idempotent anyway.

### Option C: Storage event notification
- The storage server emits an object-created event for the completed multipart upload to a webhook or broker, which enqueues the job.
- **Pros:** The trigger does not depend on the request that completed the upload surviving.
- **Cons:** Server-specific configuration that does not port between S3-compatible servers or to AWS. Another cross-component contract to test. Someone must still call `CompleteMultipartUpload`.

**Recommendation:** **Option A (enqueue from the completion use case, idempotently)** — the API already issues the completing call, and a deterministic job id makes retries safe. It accepts a narrow crash window in exchange for no new tables or services; Option B is the upgrade if that window proves real.

**Decision:** A (enqueue from completion, idempotently)

---

## TD-10: Video Status Model

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The phase brief describes the cycle as draft → processing → ready/error. Fase 04 later adds "rascunho → publicação" and public/unlisted visibility. "Draft" is an editorial state while "processing/ready/error" are pipeline states, so the model chosen now decides how much Fase 04 has to change.

**Options:**

### Option A: One linear `status` enum
- `draft → processing → ready | error`. `draft` means created with the upload not yet completed.
- **Pros:** One column and one state machine, literally the cycle the brief and the acceptance criteria name. Fase 04 can append `published` after `ready`.
- **Cons:** Mixes editorial and pipeline meaning: a `ready` video is still unpublished, yet no longer labeled draft. A published video that is reprocessed cannot be represented.

### Option B: Two orthogonal columns
- An editorial `status` (`draft` now, `published` in Fase 04) and a `processing_status` (`pending_upload → processing → ready | failed`).
- **Pros:** The video stays a draft through the whole of Phase 03, as the capability says. Fase 04 adds an editorial value without touching the pipeline machine.
- **Cons:** Two enums to keep coherent and more combinations to test. The brief's single arrow is spread over two fields.

### Option C: One enum with an explicit upload stage
- `uploading → uploaded → processing → ready | failed`, with the editorial state deferred to Fase 04.
- **Pros:** Distinguishes "upload in progress" from "waiting in the queue".
- **Cons:** There is no `draft` value, so the capability and the acceptance criterion are not literally met. Fase 04 still adds a column.

**Recommendation:** **Option A (one linear `status` enum)** — it is the smallest model and matches the cycle the acceptance criteria name. It gives up a clean editorial/pipeline separation; Option B is the better fit if Fase 04 is expected to need reprocessing of published videos.

**Decision:** A (one linear `status` enum)

---

## TD-11: Processing Failure and Retry Policy

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Processing can fail for transient reasons (storage or network unavailable, worker restarted) or permanent ones (the file is not a video). The policy decides what the user sees and whether a 10GB re-upload is ever needed. `.claude/rules/nestjs-services.md` already requires background handlers to log and route failures instead of crashing. Depends on TD-07 and TD-10.

**Options:**

### Option A: Bounded retries with error classification
- Transient errors retry a fixed number of times with exponential backoff; permanent errors fail immediately without retrying. After exhaustion the video moves to `error` with a stored failure reason, and the failed job is kept for inspection. A crashed worker's job is recovered by the queue's stall detection.
- **Pros:** Transient faults heal without user action. Invalid files fail fast. The terminal state is visible in the database.
- **Cons:** Errors must be classified. The processor must be idempotent, since a retry repeats the whole job.

### Option B: Fail fast
- One attempt; any error moves the video to `error`.
- **Pros:** Simplest and fully predictable.
- **Cons:** A brief storage outage permanently fails videos, and the only recovery is uploading up to 10GB again.

### Option C: Retries plus dead-letter queue and manual reprocess
- Option A, plus exhausted jobs move to a dead-letter queue and an endpoint re-enqueues a failed video.
- **Pros:** Operational control and an audit trail.
- **Cons:** An extra queue, endpoint and authorization rule that no Phase 03 capability asks for.

**Recommendation:** **Option A (bounded retries with error classification)** — it protects the user from re-uploading because of a transient fault, using retry, backoff and unrecoverable-error features the queue already provides. A manual reprocess endpoint is left out as unrequested scope.

**Decision:** A (bounded retries with error classification)

---

## TD-12: FFmpeg and ffprobe Integration

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker extracts duration and metadata with `ffprobe` and one frame with `ffmpeg`. The choice is how those binaries reach the image and how Node drives them.

**Options:**

### Option A: System binaries driven by `child_process.spawn`
- Install the distribution's `ffmpeg` package in the image; a small typed wrapper spawns `ffprobe` (JSON output) and `ffmpeg`.
- **Pros:** No npm dependency. Full control over arguments, timeouts and process termination. The binary version is set by the image.
- **Cons:** The project owns argument building, stderr capture and exit-code mapping. The distribution's FFmpeg lags upstream. The image grows.

### Option B: `fluent-ffmpeg`
- The long-standing wrapper with a chainable API and `ffprobe`/screenshot helpers.
- **Pros:** Less code to write; widely known.
- **Cons:** Deprecated on npm and archived upstream — no fixes for new FFmpeg versions. It still needs the system binaries.

### Option C: npm-distributed static binaries
- `ffmpeg-static` and `ffprobe-static` provide the binaries; Node spawns them as in Option A.
- **Pros:** No system package layer; versions are pinned by the lockfile.
- **Cons:** Binaries are downloaded during `npm install`, adding an install-time network dependency and supply-chain surface. The two packages are maintained separately.

**Recommendation:** **Option A (system binaries with `spawn`)** — the worker runs two fixed commands, so a wrapper library saves little, and the only popular one is unmaintained.

**Decision:** A (system binaries with `spawn`)

**Revisions:**
- 2026-12-01 — Metadata set fixed: the worker persists duration, width, height, video codec, audio codec, container format, bitrate and frame rate from `ffprobe`, plus the real stored file size read from storage. Rationale: resolves AMB-3 of the Phase 03 validation ("metadados" was unspecified); codec and container tell whether a browser can play the untranscoded original.

---

## TD-13: Worker Access to the Source Object

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Sources can be 10GB. How the worker reads them determines processing time, disk needs and how many jobs can run at once. Depends on TD-04 and TD-12.

**Options:**

### Option A: Remote read through a presigned URL
- The worker passes `ffprobe`/`ffmpeg` a presigned GET URL signed for the internal endpoint. FFmpeg reads over HTTP with Range requests, and seeking before the input reads only the region around the wanted frame.
- **Pros:** No 10GB transfer and no scratch disk. Processing time is largely independent of file size.
- **Cons:** Files with their index at the end need extra seeks. Behavior depends on the storage server's Range support and must be proven by an integration test. Some containers or damaged files force near-full reads.

### Option B: Download, then process locally
- Stream the object to a scratch directory, run the tools on the local file, delete it.
- **Pros:** Works for any container and has no HTTP seeking quirks.
- **Cons:** A full transfer and at least 10GB of scratch space per concurrent job. Latency grows with file size. Crashes leave files to clean up.

### Option C: Remote read with download fallback
- Try Option A; on failure, fall back to Option B.
- **Pros:** Fast path for normal files, robustness for odd ones.
- **Cons:** Two code paths to build and test.

**Recommendation:** **Option A (remote read through a presigned URL)** — only metadata and one frame are needed, so downloading 10GB to read a few megabytes is the wrong default. Add the fallback only if tests show accepted formats failing over HTTP.

**Decision:** A (remote read through a presigned URL)

---

## TD-14: Thumbnail Frame Selection

**Scope:** Backend

**Capability:** Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The capability asks for a thumbnail from "a frame" without saying which. The choice trades visual quality against processing cost and test determinism. Depends on TD-12 and TD-13.

**Options:**

### Option A: Fixed timestamp
- Take the frame at a constant offset (for example 1 second), clamped to the duration.
- **Pros:** Simplest; one seek; deterministic.
- **Cons:** Often lands on a black frame, fade-in or logo.

### Option B: Relative position
- Take the frame at a fixed fraction of the duration reported by `ffprobe` (for example 10%).
- **Pros:** Skips intros and scales with video length. Still one seek and deterministic.
- **Cons:** Needs a known duration, with a fallback to Option A when the probe reports none.

### Option C: Content-aware selection
- Use FFmpeg's `thumbnail` filter or scene detection to pick a representative frame.
- **Pros:** Best visual result.
- **Cons:** Decodes many frames — more CPU, and more data read over HTTP under TD-13 Option A. Output can vary across FFmpeg versions, which makes assertions harder.

**Recommendation:** **Option B (relative position)** — it avoids the typical black first frame at the cost of one extra input, the duration the worker has already extracted.

**Decision:** B (relative position)

---

## TD-15: Unique Video URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** The project plan asks for a short URL that never conflicts with another video. Entities use UUID primary keys. The identifier is assigned when the draft is created, so the URL exists before the upload finishes.

**Options:**

### Option A: Random short identifier in its own unique column
- An 11-character URL-safe random string (about 66 bits) stored in a dedicated column with a UNIQUE constraint; on the rare collision, generate again.
- **Pros:** Short and non-enumerable. The database constraint makes a conflict impossible. Decoupled from the primary key.
- **Cons:** An extra column and index, and a retry path that must use a SAVEPOINT per attempt (`.claude/rules/typeorm-queries.md`). `nanoid` is ESM-only and its latest major excludes Node 25 in `engines`, so generation should use `node:crypto`.

### Option B: Expose the UUID primary key
- Use the existing UUID in the URL.
- **Pros:** No extra code or column; uniqueness is inherent.
- **Cons:** 36 characters — not the short URL the plan asks for. Ties the public URL to the primary key permanently.

### Option C: Encoded sequence
- Encode a database sequence with Sqids into a short string.
- **Pros:** Shortest identifiers; unique by construction, with no retry path.
- **Cons:** Needs a sequence next to the UUID key. Sqids values are decodable and therefore enumerable, which would expose drafts and conflicts with Fase 04's unlisted videos.

**Recommendation:** **Option A (random short identifier in its own unique column)**, generated with `node:crypto` — it is the only option that is both short and non-enumerable, and it adds no dependency.

**Decision:** A (random short identifier, unique column)

---

## TD-16: Media Delivery for Streaming and Download

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Both capabilities serve the same stored original. Phase 03 has no transcoding capability — processing is metadata and thumbnail only. The architecture diagram already draws the frontend streaming from object storage. Both sides are affected: the backend decides what it returns, the player decides what it loads. Depends on TD-03 and TD-04.

**Options:**

### Option A: Presigned GET URLs served by storage
- The API authorizes the request and returns a short-lived presigned URL. Storage answers Range requests with `206 Partial Content`, giving progressive streaming and seeking. Download uses the same object with a content-disposition override that forces a file save.
- **Backend:** two small endpoints returning a URL and its expiry. **Frontend:** the player uses the URL as the video source and asks again when it expires.
- **Pros:** No media bytes through the API or BFF. One mechanism for both capabilities. Matches the diagram.
- **Cons:** URLs expire during long sessions. No adaptive bitrate — playback depends on the browser supporting the uploaded container and codec. A leaked URL grants access until it expires.

### Option B: Range proxy in the API
- An API endpoint reads the `Range` header, fetches that range from storage and pipes it back with `206`.
- **Backend:** streaming endpoint with Range handling. **Frontend:** a stable URL through the BFF.
- **Pros:** Per-request authorization and no expiring URLs. Storage stays hidden.
- **Cons:** Every byte flows through Node and the BFF, so API load grows with viewers. Reimplements what storage does natively. Contradicts the diagram.

### Option C: HLS adaptive streaming
- The worker transcodes each upload into HLS renditions; the player loads playlists and segments.
- **Backend:** transcoding pipeline and playlist storage. **Frontend:** an HLS-capable player.
- **Pros:** Adaptive quality, fast start, and playback independent of the uploaded format.
- **Cons:** Transcoding 10GB sources is heavy in CPU, time and storage, and no Phase 03 capability asks for it. Many objects per video complicate signing.

**Recommendation:** **Option A (presigned GET URLs served by storage)** — it satisfies "sem necessidade de download completo" with Range requests the storage server already implements, and reuses the same mechanism for download. The API returns the URL as JSON rather than redirecting, so the BFF decides how to hand it to the player. It gives up adaptive bitrate and format independence, which belong to a transcoding phase.

**Decision:** A (presigned GET URLs served by storage)

---

## TD-17: Access Policy for Playback and Download before Publishing Exists

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** In Phase 03 every video is a draft. Publishing and visibility arrive in Fase 04; anonymous viewing is an explicit Fase 05 capability. The plan's Authorization Matrix needs a rule for who may obtain playback and download URLs now. Depends on TD-10 and TD-16.

**Options:**

### Option A: Owner only
- Every video endpoint requires authentication and ownership of the channel; playback and download URLs are issued only to the owner, and only when the video is ready.
- **Pros:** Drafts never leak. Nothing has to be restricted later — Fases 04 and 05 widen access deliberately.
- **Cons:** The unique URL is not publicly resolvable until a later phase.

### Option B: Anyone with the link
- Read endpoints are public: whoever holds the unique URL can play or download a ready video; changes stay owner-only.
- **Pros:** The unique URL is shareable immediately.
- **Cons:** Every draft becomes effectively unlisted before the publish flow exists, and Fase 04 would have to restrict it — a breaking change. Preempts capabilities that belong to Fases 04 and 05.

**Recommendation:** **Option A (owner only)** — with no publish flow yet, the owner is the only party with a legitimate reason to see a draft, and widening access later is non-breaking while narrowing it is not.

**Decision:** A (owner only)

---

## TD-18: Test Strategy for Storage, Queue and FFmpeg

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The project's testing guide (`testing-guide-nestjs-project`, external systems reference) prescribes a local-filesystem adapter for object storage in tests and a real broker for the queue. Presigned multipart uploads and Range delivery are S3 behaviors a filesystem adapter cannot exercise, and the phase brief requires real infrastructure exercised by tests. The conflict needs an explicit decision. Depends on TD-01, TD-07, TD-08 and TD-12.

**Options:**

### Option A: Real Compose services for integration and e2e tests
- Tests use the real storage server (test buckets, cleaned per suite) and the real queue (dedicated queue names, emptied per suite). FFmpeg runs for real on a tiny video generated at test time with FFmpeg's own test source, so no binary fixture is committed. Unit tests mock the storage and queue collaborators.
- **Pros:** Proves presigning, multipart, Range and probing against the real thing. Consistent with how the database and Mailpit are already tested.
- **Cons:** Slower suites. FFmpeg must be present in the image where tests run. The testing guide's storage section must be revised.

### Option B: Keep the guide's filesystem adapter
- A storage abstraction with a local-filesystem driver for development and tests, and an S3 driver for production.
- **Pros:** Fast; no storage container in tests.
- **Cons:** Presigned URLs, multipart and `206` responses do not exist on a filesystem, so the core Phase 03 behaviors would go untested. A second driver that never runs in production.

### Option C: Testcontainers per suite
- Each suite starts its own disposable storage and Redis containers.
- **Pros:** Hermetic isolation.
- **Cons:** Tests run inside `nestjs-api`, so this needs the Docker socket mounted into the container. Diverges from the shared-Compose, serial-suite convention.

**Recommendation:** **Option A (real Compose services)** — the behaviors this phase adds only exist on a real S3 server and a real queue. Choosing it supersedes the filesystem strategy in the testing guide; updating that guide is a separate task, not part of this phase's research.

**Decision:** A (real Compose services)

**Revisions:**
- 2026-12-09 — Testing-guide update placed: revising the storage section of `testing-guide-nestjs-project` (local-filesystem adapter replaced by the real storage server) is a separate task outside Phase 03, and it must land before `/implement` of this phase. Rationale: resolves IC-1 of the Phase 03 validation (the guide update had no owner and no ordering).

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Local S3-compatible storage server | A (MinIO through the Chainguard image) | **A** |
| TD-02 | Backend | S3 client library | A (AWS SDK v3) | **A** |
| TD-03 | Backend | Bucket and object-key layout | B (two buckets by access profile) | **B** |
| TD-04 | Backend | Storage endpoint topology for presigned URLs | A (dual endpoint configuration) | **A** |
| TD-05 | Cross-layer | Upload protocol for files up to 10GB | A (S3 multipart with presigned part URLs) | **A** |
| TD-06 | Backend | Upload limits and validation policy | A (declare, then verify on completion) | **A** |
| TD-07 | Backend | Queue technology | A (BullMQ on Redis) | **A** |
| TD-08 | Backend | Worker runtime topology | A (second entrypoint in the same project) | **A** |
| TD-09 | Backend | Processing trigger and enqueue consistency | A (enqueue from completion, idempotently) | **A** |
| TD-10 | Backend | Video status model | A (one linear `status` enum) | **A** |
| TD-11 | Backend | Processing failure and retry policy | A (bounded retries with error classification) | **A** |
| TD-12 | Backend | FFmpeg and ffprobe integration | A (system binaries with `spawn`) | **A** |
| TD-13 | Backend | Worker access to the source object | A (remote read through a presigned URL) | **A** |
| TD-14 | Backend | Thumbnail frame selection | B (relative position) | **B** |
| TD-15 | Backend | Unique video URL identifier | A (random short identifier, unique column) | **A** |
| TD-16 | Cross-layer | Media delivery for streaming and download | A (presigned GET URLs served by storage) | **A** |
| TD-17 | Backend | Access policy before publishing exists | A (owner only) | **A** |
| TD-18 | Backend | Test strategy for storage, queue and FFmpeg | A (real Compose services) | **A** |
