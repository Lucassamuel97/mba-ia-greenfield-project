<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## StreamTube: video upload and processing

The API receives video uploads, a separate worker process extracts their metadata and thumbnail, and the storage server delivers the files. Everything runs in Docker Compose.

### Services

| Service | What it is | Host ports |
|---------|------------|------------|
| `nestjs-api` | The API. The container stays idle until you start the server in it | `3000` |
| `video-worker` | Consumes the video processing queue with `ffprobe` and `ffmpeg`. Same image and code as the API, started through `src/worker.ts`. Serves no HTTP | none |
| `db` | PostgreSQL 17 | `5432` |
| `minio` | S3-compatible object storage: video files and thumbnails | `9000` (S3 API), `9001` (console) |
| `redis` | Redis 7.4, the backend of the BullMQ queue `video-processing` | `6379` |
| `mailpit` | Catches the e-mails the API sends | `1025` (SMTP), `8025` (inbox) |

### Running

```bash
cp .env.example .env                        # first time only
docker compose up -d                        # starts every service, the worker included
docker compose exec nestjs-api npm install  # first time only
docker compose exec nestjs-api npm run migration:run
docker compose up -d video-worker           # first time only, see below
docker compose exec nestjs-api npm run start:dev
```

`docker compose up -d` already starts the worker in watch mode. On a fresh clone it cannot start before the dependencies are installed, which is why it is started again after `npm install`. To control it alone:

```bash
docker compose up -d video-worker    # start
docker compose logs -f video-worker  # follow what it is processing
docker compose stop video-worker     # stop; it finishes the job in progress first
```

The API never processes videos: with the worker stopped, completed uploads stay in `processing`, and are processed when it comes back.

The two buckets are created when the API or the worker starts, so there is nothing to set up in the storage server. Its console is at <http://localhost:9001> (user `streamtube`, password `streamtube-secret`).

### Environment variables

Added to `.env.example` by the video feature. The defaults work with the Compose services.

| Variable | Default | Purpose |
|----------|---------|---------|
| `S3_ENDPOINT` | `http://minio:9000` | Address the API and the worker use to reach the storage server: the Compose service name |
| `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Address the browser uses. It only signs the URLs handed to the client |
| `S3_REGION` | `us-east-1` | Region used in the request signatures |
| `S3_ACCESS_KEY_ID` | required | Storage credentials |
| `S3_SECRET_ACCESS_KEY` | required | Storage credentials |
| `S3_BUCKET_VIDEOS` | `streamtube-videos` | Private bucket of the uploaded files |
| `S3_BUCKET_THUMBNAILS` | `streamtube-thumbnails` | Bucket of the thumbnails, readable by anyone |
| `S3_UPLOAD_URL_EXPIRES_SECONDS` | `3600` | Validity of the signed URLs that upload a part |
| `S3_DOWNLOAD_URL_EXPIRES_SECONDS` | `900` | Validity of the signed URLs that play or download a video |
| `REDIS_HOST` | `redis` | Redis host: the Compose service name |
| `REDIS_PORT` | `6379` | Redis port |
| `QUEUE_PREFIX` | `bull` | Key prefix of the queues in Redis |
| `VIDEO_MAX_SIZE_BYTES` | `10737418240` (10 GiB) | Largest video accepted |
| `VIDEO_UPLOAD_PART_SIZE_BYTES` | `67108864` (64 MiB) | Size of each upload part; at least 5 MiB |
| `MINIO_API_PORT` | `9000` | Host port of the storage API. Read by Compose only |
| `MINIO_CONSOLE_PORT` | `9001` | Host port of the storage console. Read by Compose only |

### Upload flow

1. `POST /videos` creates a draft and answers with the part size and the number of parts.
2. `POST /videos/:publicId/upload/part-urls` signs one URL per part. The client sends each part straight to the storage server with `PUT` and keeps the `ETag` header of each response. `GET /videos/:publicId/upload/parts` lists what is already stored, to resume an interrupted upload.
3. `POST /videos/:publicId/upload/complete` assembles the file and queues the processing; the video moves to `processing`. `DELETE /videos/:publicId/upload` cancels instead.
4. The worker moves the video to `ready`, or to `error` with a `failure_reason`. Poll `GET /videos/:publicId`.
5. `GET /videos/:publicId/playback-url` and `GET /videos/:publicId/download-url` return short-lived signed URLs served by the storage server.

`api.http` has every request of this flow.

### Troubleshooting

**A signed URL fails with `SignatureDoesNotMatch`, or the browser cannot connect to it.** The host is part of the signature, and URLs for the client are signed for `S3_PUBLIC_ENDPOINT`. That value must be the address the browser really uses. If you changed `MINIO_API_PORT` because port `9000` was taken, set `S3_PUBLIC_ENDPOINT` to the new port and restart the API. Inside a container that address is not reachable: containers use `S3_ENDPOINT`.

**`NoSuchBucket`.** The buckets are created only when the API or the worker starts. If they were removed afterwards — through the console, for example — or the bucket names changed in `.env`, restart the worker (`docker compose restart video-worker`) or the API.

**A video stays in `processing`.** Nothing is consuming the queue. Check `docker compose ps video-worker` and `docker compose logs video-worker`, and start the service if it is stopped; the pending jobs run as soon as it connects.

**A video ends in `error`.** `failure_reason` tells why: `INVALID_MEDIA` means the file is not a readable video, and uploading it again will fail the same way; `PROCESSING_FAILED` means processing failed three times for another reason, described in the worker logs. Failed jobs stay in Redis for inspection.

### Abandoned uploads on AWS S3

An upload that is neither completed nor cancelled leaves its parts in storage. Locally, MinIO discards them after 7 days (`MINIO_API_STALE_UPLOADS_EXPIRY` in `compose.yaml`). MinIO does not accept the equivalent S3 lifecycle action, so the application sends no lifecycle rule, and on AWS S3 the videos bucket must be given one when it is provisioned:

```json
{
  "Rules": [
    {
      "ID": "abort-incomplete-multipart-uploads",
      "Status": "Enabled",
      "Filter": {},
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
    }
  ]
}
```

```bash
aws s3api put-bucket-lifecycle-configuration \
  --bucket <videos-bucket> \
  --lifecycle-configuration file://lifecycle.json
```

Without this rule the parts of abandoned uploads are kept, and billed, indefinitely. The draft rows of abandoned uploads stay in the database in both environments.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
