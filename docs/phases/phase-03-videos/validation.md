---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 21
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-01T10:52:57-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-30T21:09:23-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Draft pre-registration: fields held at creation and boundary with Phase 04"
  - id: AMB-2
    status: open
    summary: "Abandoned or never-completed uploads: fate of the draft and partial data"
  - id: AMB-3
    status: open
    summary: "Metadata extraction: which fields beyond duration are extracted and stored"
  - id: OQ-1
    status: open
    summary: "TD-01 pending — Local S3-Compatible Storage Server"
  - id: OQ-2
    status: open
    summary: "TD-02 pending — S3 Client Library"
  - id: OQ-3
    status: open
    summary: "TD-03 pending — Bucket and Object-Key Layout"
  - id: OQ-4
    status: open
    summary: "TD-04 pending — Storage Endpoint Topology for Presigned URLs under Docker"
  - id: OQ-5
    status: open
    summary: "TD-05 pending — Upload Protocol for Files up to 10GB"
  - id: OQ-6
    status: open
    summary: "TD-06 pending — Upload Limits and Validation Policy"
  - id: OQ-7
    status: open
    summary: "TD-07 pending — Queue Technology"
  - id: OQ-8
    status: open
    summary: "TD-08 pending — Worker Runtime Topology"
  - id: OQ-9
    status: open
    summary: "TD-09 pending — Processing Trigger and Enqueue Consistency"
  - id: OQ-10
    status: open
    summary: "TD-10 pending — Video Status Model"
  - id: OQ-11
    status: open
    summary: "TD-11 pending — Processing Failure and Retry Policy"
  - id: OQ-12
    status: open
    summary: "TD-12 pending — FFmpeg and ffprobe Integration"
  - id: OQ-13
    status: open
    summary: "TD-13 pending — Worker Access to the Source Object"
  - id: OQ-14
    status: open
    summary: "TD-14 pending — Thumbnail Frame Selection"
  - id: OQ-15
    status: open
    summary: "TD-15 pending — Unique Video URL Identifier"
  - id: OQ-16
    status: open
    summary: "TD-16 pending — Media Delivery for Streaming and Download"
  - id: OQ-17
    status: open
    summary: "TD-17 pending — Access Policy for Playback and Download before Publishing…"
  - id: OQ-18
    status: open
    summary: "TD-18 pending — Test Strategy for Storage, Queue and FFmpeg"
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — Capability "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" does not say what the draft record holds at creation. The phase needs a video row before any descriptive data exists, and the neighbor Phase 04 ("Gerenciamento de Vídeos e Canal") owns video management, so descriptive fields such as title and description could either be created now with a default or placeholder, or be left for Phase 04. Explicit choice: state which fields the draft carries when the upload starts and where each value comes from (for example, the original filename as title), and which fields are deferred to Phase 04.
- **AMB-2** — Capabilities "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" and "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance" together imply a draft that exists before its file does, but nothing in scope says what happens when the upload is abandoned or never completes: whether the draft row and any partially uploaded data are kept, expired or cleaned up, and after how long. No TD topic in `## Decisions Index` names this case. Explicit choice: define the expected lifecycle of an incomplete upload, or confirm that it falls under an existing TD (`phase-03-videos/TD-05` or `phase-03-videos/TD-06`) and record it there.
- **AMB-3** — Capability "Processamento automático do vídeo após upload (extração de duração e metadados)" names duration but leaves "metadados" open. The list decides which columns the video record gets and what the worker must parse. Explicit choice: enumerate the metadata fields to extract and persist besides duration (for example resolution, codec, bitrate, frame rate, file size, container format), or state that duration is the only one required in this phase.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-1** — `phase-03-videos/TD-01` pending — Local S3-Compatible Storage Server. Resolution: fill the **Decision:** field of TD-01 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-2** — `phase-03-videos/TD-02` pending — S3 Client Library. Resolution: fill the **Decision:** field of TD-02 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-3** — `phase-03-videos/TD-03` pending — Bucket and Object-Key Layout. Resolution: fill the **Decision:** field of TD-03 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-4** — `phase-03-videos/TD-04` pending — Storage Endpoint Topology for Presigned URLs under Docker. Resolution: fill the **Decision:** field of TD-04 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-5** — `phase-03-videos/TD-05` pending — Upload Protocol for Files up to 10GB. Resolution: fill the **Decision:** field of TD-05 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-6** — `phase-03-videos/TD-06` pending — Upload Limits and Validation Policy. Resolution: fill the **Decision:** field of TD-06 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-7** — `phase-03-videos/TD-07` pending — Queue Technology. Resolution: fill the **Decision:** field of TD-07 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-8** — `phase-03-videos/TD-08` pending — Worker Runtime Topology. Resolution: fill the **Decision:** field of TD-08 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-9** — `phase-03-videos/TD-09` pending — Processing Trigger and Enqueue Consistency. Resolution: fill the **Decision:** field of TD-09 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-10** — `phase-03-videos/TD-10` pending — Video Status Model. Resolution: fill the **Decision:** field of TD-10 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-11** — `phase-03-videos/TD-11` pending — Processing Failure and Retry Policy. Resolution: fill the **Decision:** field of TD-11 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-12** — `phase-03-videos/TD-12` pending — FFmpeg and ffprobe Integration. Resolution: fill the **Decision:** field of TD-12 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-13** — `phase-03-videos/TD-13` pending — Worker Access to the Source Object. Resolution: fill the **Decision:** field of TD-13 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-14** — `phase-03-videos/TD-14` pending — Thumbnail Frame Selection. Resolution: fill the **Decision:** field of TD-14 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-15** — `phase-03-videos/TD-15` pending — Unique Video URL Identifier. Resolution: fill the **Decision:** field of TD-15 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-16** — `phase-03-videos/TD-16` pending — Media Delivery for Streaming and Download. Resolution: fill the **Decision:** field of TD-16 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-17** — `phase-03-videos/TD-17` pending — Access Policy for Playback and Download before Publishing…. Resolution: fill the **Decision:** field of TD-17 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.
- **OQ-18** — `phase-03-videos/TD-18` pending — Test Strategy for Storage, Queue and FFmpeg. Resolution: fill the **Decision:** field of TD-18 in `docs/decisions/technical-decisions-phase-03-videos.md`, then re-run `/plan-validate phase-03-videos`.

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
