---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1183.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-01T18:12:10-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1183.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-01T18:12:10-03:00"
  bullmq:
    version: "^6.7.10"
    context7_id: "/websites/bullmq_io"
    fetched_at: "2026-12-01T18:12:10-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-01T18:12:10-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T15:32:25-03:00"
---

# Library References

Distilled docs for the libraries decided in `docs/decisions/technical-decisions-phase-03-videos.md`. Pulled via Context7 on 2026-12-01; versions checked against the npm registry the same day. Each `###` section is one library.

### @aws-sdk/client-s3

_Decided by `phase-03-videos/TD-02`. Used by TD-03, TD-04, TD-05, TD-06, TD-13 and TD-16. Latest on npm: 3.1183.0, `engines.node >= 20`._

**Client for an S3-compatible server.** A static `endpoint` overrides the SDK's rule-based endpoint resolution; `forcePathStyle: true` puts the bucket in the URL path instead of the hostname.

```typescript
import { S3Client } from '@aws-sdk/client-s3';

const client = new S3Client({
  endpoint: 'http://<storage-host>:9000',
  forcePathStyle: true,
  region: 'us-east-1',
  credentials: { accessKeyId: '...', secretAccessKey: '...' },
});
```

**Checksum defaults.** The S3 constructor options `requestChecksumCalculation` and `responseChecksumValidation` accept `WHEN_REQUIRED` or `WHEN_SUPPORTED` (see aws-sdk-js-v3 issue #6810). TD-02 sets `requestChecksumCalculation: 'WHEN_REQUIRED'`. The SDK's own `lib-storage` shows why it matters for multipart: under `WHEN_SUPPORTED` it adds `ChecksumAlgorithm` (CRC32 by default) to `CreateMultipartUpload`, and then every part's checksum must be forwarded in the `CompleteMultipartUpload` part list.

**Multipart commands** (the handshake of TD-05):

- `CreateMultipartUploadCommand({ Bucket, Key, ... })` returns `UploadId`.
- `UploadPartCommand({ Bucket, Key, UploadId, PartNumber, Body })` returns `ETag`. In this phase the command is presigned, not sent by the API.
- `ListPartsCommand({ Bucket, Key, UploadId })` lists the parts already stored (resume).
- `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })`.
- `AbortMultipartUploadCommand({ Bucket, Key, UploadId })`.

**Response header overrides on `GetObject`.** `Cache-Control`, `Content-Disposition`, `Content-Encoding`, `Content-Language`, `Content-Type` and `Expires` can be overridden through the query parameters `response-cache-control`, `response-content-disposition`, and so on (the `ResponseContentDisposition` and sibling inputs of `GetObjectCommand`). These parameters only work on a signed request: an Authorization header or a presigned URL. This is the mechanism behind TD-16's forced-download URL.

### @aws-sdk/s3-request-presigner

_Decided by `phase-03-videos/TD-02`. Used by TD-04, TD-05, TD-13 and TD-16. Latest on npm: 3.1183.0._

**API.** `getSignedUrl(client, command, options)` presigns any command, including `UploadPartCommand` and `GetObjectCommand`.

```typescript
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const url = await getSignedUrl(
  client,
  new GetObjectCommand({ Bucket, Key, ResponseContentDisposition: 'attachment; filename="video.mp4"' }),
  { expiresIn: 900 },
);
```

**What is and is not signed by default.**

- The presigner always sets `X-Amz-Content-Sha256` to `UNSIGNED-PAYLOAD`: the body of a presigned `UploadPart` is not hashed into the signature. Part integrity has to come from `Content-MD5` or `x-amz-checksum-*` headers if it is wanted.
- `content-type` is added to the unsignable headers by default.
- To force a standard header to be signed and required on the request, pass `signableHeaders: new Set(['content-type'])`.
- To force an `x-amz-*` header to be signed and present, pass it in `unhoistableHeaders`, for example `unhoistableHeaders: new Set(['x-amz-checksum-sha256'])`.

**Host in the signature.** The URL is built from the endpoint of the client passed to `getSignedUrl`. Under TD-04 the client configured with the public endpoint signs client-facing URLs, and the client with the internal endpoint signs the URL the worker hands to FFmpeg (TD-13).

### bullmq

_Decided by `phase-03-videos/TD-07`. Used by TD-08, TD-09, TD-11 and TD-18. Latest on npm: 6.7.10._

**Redis client is a peer dependency in v6.** Changelog 6.0.0, breaking change: `ioredis` is no longer installed as a direct dependency; it is an optional peer and Redis users must install it explicitly. By default BullMQ creates its connections with `ioredis`, and the `connection` options are passed to the ioredis constructor (default `localhost:6379`). npm lists the optional peers of 6.7.10 as `ioredis >= 5`, `redis >= 5`, `pg >= 8` and `bullmq-otel >= 2`. Using `redis` (node-redis) instead requires assigning `RedisConnection.clientFactory` and wrapping the client with `createNodeRedisClient`. TD-07 names "a Redis client" without choosing one; `ioredis` is the default path.

**Worker connections.** For workers on ioredis, `maxRetriesPerRequest` must be `null`; BullMQ sets it when it creates the connection itself and warns if an existing ioredis instance is passed with another value.

**Retries and backoff** (TD-11). `attempts` is the total number of tries (default `1`, meaning no retry). Without `backoff`, a retry is immediate. Exponential backoff waits `2 ^ (attempts - 1) * delay` milliseconds.

```typescript
await queue.add('process-video', data, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
});
```

**Permanent failures** (TD-11). Throwing `UnrecoverableError` from the processor moves the job to the failed set without further retries, whatever `attempts` says.

```typescript
import { UnrecoverableError } from 'bullmq';

throw new UnrecoverableError('not a video');
```

**Deterministic job id** (TD-09). The `jobId` option overrides the generated id; adding a job whose id already exists does not add it again. Uniqueness is the caller's responsibility.

**Retention** (TD-11). `removeOnComplete` and `removeOnFail` accept a boolean, a count or a `KeepJobs` object (`age` and/or `count`). The default keeps jobs in the completed and failed sets. Eviction by `age` or `count` is best-effort and only evaluated when another job finishes or fails.

_Not covered by this fetch: stalled-job settings (`stalledInterval`, `maxStalledCount`). Look them up before tuning stall recovery._

### @nestjs/bullmq

_Decided by `phase-03-videos/TD-07`. Used by TD-08, TD-09 and TD-11. Pin the 11.x line: 11.0.5 has no `type: module` and declares peers `bullmq ^3 || ^4 || ^5 || ^6` and `@nestjs/common` / `@nestjs/core ^10 || ^11`. The npm `latest` tag is 12.0.2, the ESM line the decisions doc rules out for this CommonJS project._

**Root connection.** `BullModule.forRootAsync` takes a factory with `inject`; the factory returns the root options, including `connection`.

```typescript
BullModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    connection: config.get('bullmq.connection'),
  }),
});
```

**Queues.** `BullModule.registerQueue(...options)` registers one or more queues (`{ name, connection?, processors? }`) and exports their queue providers. Entries in `processors` create `Worker` instances eagerly. An `onApplicationShutdown` hook closes the workers and then the queue.

**Processors.** A class decorated with `@Processor('queue-name')` must extend `WorkerHost` and implement `process(job, token?)`. A second argument carries BullMQ worker options such as `concurrency` and `limiter`.

```typescript
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('videos', { concurrency: 2 })
export class VideoProcessor extends WorkerHost {
  async process(job: Job<{ videoId: string }>): Promise<void> {
    // ...
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, err: Error) {
    // ...
  }
}
```

**Worker events.** `@OnWorkerEvent(name)` binds a method to the Worker created for the enclosing processor. Names come from BullMQ's `WorkerListener` (`active`, `completed`, `failed`, `error`, `progress`, `stalled`, `ready`, `closing`, `closed`, `drained`, `paused`, `resumed`). Listeners on request-scoped processors are skipped with a warning.

**Implication for TD-08.** A Worker is created for every `@Processor` class that a module provides, so the processor provider belongs only in the module graph of the worker entrypoint. The API process registers the queue to add jobs and provides no processor.
