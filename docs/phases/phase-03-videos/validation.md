---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 2
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-01T18:12:10-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-01T18:09:04-03:00"
issues:
  - id: IC-1
    status: open
    summary: "TD-18 real Compose services vs testing guide's local-adapter storage strategy"
  - id: AMB-4
    status: open
    summary: "Upload limits: max size, part size and content-type allowlist unconfirmed"
  - id: AMB-1
    status: resolved
    summary: "Draft pre-registration: fields held at creation and boundary with Phase 04"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-2
    status: resolved
    summary: "Abandoned or never-completed uploads: fate of the draft and partial data"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-3
    status: resolved
    summary: "Metadata extraction: which fields beyond duration are extracted and stored"
    resolved_by: phase-03-videos/TD-12
  - id: OQ-1
    status: resolved
    summary: "TD-01 pending — Local S3-Compatible Storage Server"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-2
    status: resolved
    summary: "TD-02 pending — S3 Client Library"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-3
    status: resolved
    summary: "TD-03 pending — Bucket and Object-Key Layout"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-4
    status: resolved
    summary: "TD-04 pending — Storage Endpoint Topology for Presigned URLs under Docker"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-5
    status: resolved
    summary: "TD-05 pending — Upload Protocol for Files up to 10GB"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-6
    status: resolved
    summary: "TD-06 pending — Upload Limits and Validation Policy"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-7
    status: resolved
    summary: "TD-07 pending — Queue Technology"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-8
    status: resolved
    summary: "TD-08 pending — Worker Runtime Topology"
    resolved_by: phase-03-videos/TD-08
  - id: OQ-9
    status: resolved
    summary: "TD-09 pending — Processing Trigger and Enqueue Consistency"
    resolved_by: phase-03-videos/TD-09
  - id: OQ-10
    status: resolved
    summary: "TD-10 pending — Video Status Model"
    resolved_by: phase-03-videos/TD-10
  - id: OQ-11
    status: resolved
    summary: "TD-11 pending — Processing Failure and Retry Policy"
    resolved_by: phase-03-videos/TD-11
  - id: OQ-12
    status: resolved
    summary: "TD-12 pending — FFmpeg and ffprobe Integration"
    resolved_by: phase-03-videos/TD-12
  - id: OQ-13
    status: resolved
    summary: "TD-13 pending — Worker Access to the Source Object"
    resolved_by: phase-03-videos/TD-13
  - id: OQ-14
    status: resolved
    summary: "TD-14 pending — Thumbnail Frame Selection"
    resolved_by: phase-03-videos/TD-14
  - id: OQ-15
    status: resolved
    summary: "TD-15 pending — Unique Video URL Identifier"
    resolved_by: phase-03-videos/TD-15
  - id: OQ-16
    status: resolved
    summary: "TD-16 pending — Media Delivery for Streaming and Download"
    resolved_by: phase-03-videos/TD-16
  - id: OQ-17
    status: resolved
    summary: "TD-17 pending — Access Policy for Playback and Download before Publishing…"
    resolved_by: phase-03-videos/TD-17
  - id: OQ-18
    status: resolved
    summary: "TD-18 pending — Test Strategy for Storage, Queue and FFmpeg"
    resolved_by: phase-03-videos/TD-18
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `phase-03-videos/TD-18` (decided: A, real Compose services) states that "choosing it supersedes the filesystem strategy in the testing guide; updating that guide is a separate task, not part of this phase's research", while `## Testing Requirements` still carries the guide's row "Service with side-effect dep (email, storage) — Integration: real capture service (Mailpit) or local adapter" and points to the guide's `references/external-systems.md` as the authority for storage and queue strategies. The two sources disagree on how storage is exercised in tests, and the reconciliation has no owner: the guide update is not a deliverable of this phase and no task tracks it, so the stage that loads the testing guide would receive guidance that contradicts TD-18. Explicit choice: (a) keep the guide update as a separate task and record on TD-18 that it must land before `/implement` of this phase; (b) make the guide update a deliverable of this phase, so `/plan-build` emits a step for it; (c) leave the guide as is and record on TD-18 that the TD overrides the guide for the storage, queue and FFmpeg tests of this phase.

### Ambiguities

- **AMB-4** — Capability "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance": `phase-03-videos/TD-06` (decided: A, declare then verify on completion) leaves its parameters open — "Proposed values, to be confirmed in planning: 10 GiB maximum, a fixed part size chosen by the API (64 MiB gives 160 parts at the maximum), and a content-type allowlist". Three points are unconfirmed: whether the limit is 10 GiB (10 × 1024³ bytes) or the plan's literal 10 GB (10 × 1000³ bytes); the fixed part size; and the members of the content-type allowlist, which appear nowhere in the context. The allowlist is load-bearing for another capability: per TD-06, "because TD-16 serves the original file, the allowlist decides which uploads can actually be played in a browser". Explicit choice: confirm the maximum size, the part size and the exact list of accepted content types, recorded as a revision on TD-06.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **AMB-1** _(resolved_by phase-03-videos/TD-05)_ — Draft pre-registration: fields held at creation and boundary with Phase 04. Clarification: the draft stores the original filename and a title seeded from it (extension removed); description, category, visibility and custom thumbnail stay with Fase 04, which also adds title editing. Recorded as a Revisions entry on TD-05.
- **AMB-2** _(resolved_by phase-03-videos/TD-05)_ — Abandoned or never-completed uploads: fate of the draft and partial data. Clarification: the abort endpoint cancels the multipart upload and deletes the draft row; uploads abandoned without an abort lose their parts through the bucket lifecycle rule and their draft rows stay, with no scheduled cleanup in Phase 03. Recorded as a Revisions entry on TD-05.
- **AMB-3** _(resolved_by phase-03-videos/TD-12)_ — Metadata extraction: which fields beyond duration are extracted and stored. Clarification: duration, width, height, video codec, audio codec, container format, bitrate and frame rate from `ffprobe`, plus the real stored file size. Recorded as a Revisions entry on TD-12.
- **OQ-1** _(resolved_by phase-03-videos/TD-01)_ — TD-01 pending — Local S3-Compatible Storage Server. Decided: A (MinIO through the Chainguard image).
- **OQ-2** _(resolved_by phase-03-videos/TD-02)_ — TD-02 pending — S3 Client Library. Decided: A (AWS SDK v3).
- **OQ-3** _(resolved_by phase-03-videos/TD-03)_ — TD-03 pending — Bucket and Object-Key Layout. Decided: B (two buckets by access profile).
- **OQ-4** _(resolved_by phase-03-videos/TD-04)_ — TD-04 pending — Storage Endpoint Topology for Presigned URLs under Docker. Decided: A (dual endpoint configuration).
- **OQ-5** _(resolved_by phase-03-videos/TD-05)_ — TD-05 pending — Upload Protocol for Files up to 10GB. Decided: A (S3 multipart with presigned part URLs).
- **OQ-6** _(resolved_by phase-03-videos/TD-06)_ — TD-06 pending — Upload Limits and Validation Policy. Decided: A (declare, then verify on completion).
- **OQ-7** _(resolved_by phase-03-videos/TD-07)_ — TD-07 pending — Queue Technology. Decided: A (BullMQ on Redis).
- **OQ-8** _(resolved_by phase-03-videos/TD-08)_ — TD-08 pending — Worker Runtime Topology. Decided: A (second entrypoint in the same project).
- **OQ-9** _(resolved_by phase-03-videos/TD-09)_ — TD-09 pending — Processing Trigger and Enqueue Consistency. Decided: A (enqueue from completion, idempotently).
- **OQ-10** _(resolved_by phase-03-videos/TD-10)_ — TD-10 pending — Video Status Model. Decided: A (one linear `status` enum).
- **OQ-11** _(resolved_by phase-03-videos/TD-11)_ — TD-11 pending — Processing Failure and Retry Policy. Decided: A (bounded retries with error classification).
- **OQ-12** _(resolved_by phase-03-videos/TD-12)_ — TD-12 pending — FFmpeg and ffprobe Integration. Decided: A (system binaries with `spawn`).
- **OQ-13** _(resolved_by phase-03-videos/TD-13)_ — TD-13 pending — Worker Access to the Source Object. Decided: A (remote read through a presigned URL).
- **OQ-14** _(resolved_by phase-03-videos/TD-14)_ — TD-14 pending — Thumbnail Frame Selection. Decided: B (relative position).
- **OQ-15** _(resolved_by phase-03-videos/TD-15)_ — TD-15 pending — Unique Video URL Identifier. Decided: A (random short identifier, unique column).
- **OQ-16** _(resolved_by phase-03-videos/TD-16)_ — TD-16 pending — Media Delivery for Streaming and Download. Decided: A (presigned GET URLs served by storage).
- **OQ-17** _(resolved_by phase-03-videos/TD-17)_ — TD-17 pending — Access Policy for Playback and Download before Publishing…. Decided: A (owner only).
- **OQ-18** _(resolved_by phase-03-videos/TD-18)_ — TD-18 pending — Test Strategy for Storage, Queue and FFmpeg. Decided: A (real Compose services).
