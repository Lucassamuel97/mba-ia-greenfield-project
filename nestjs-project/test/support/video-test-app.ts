import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { AuthService } from '../../src/auth/auth.service';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import queueConfig from '../../src/config/queue.config';
import storageConfig from '../../src/config/storage.config';
import videosConfig from '../../src/config/videos.config';
import type { MailService } from '../../src/mail/mail.service';
import type { StorageConfig } from '../../src/storage/s3-client.factory';
import { cleanAllTables } from '../../src/test/create-test-data-source';
import { createTestQueueConfig, emptyTestQueue } from '../../src/test/queue';
import {
  createTestStorageConfig,
  removeTestBuckets,
} from '../../src/test/storage';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../../src/videos/processing/video-processing.constants';

export interface VideoTestApp {
  app: INestApplication<App>;
  dataSource: DataSource;
  /** Storage configuration in use: the test buckets. */
  storage: StorageConfig;
  /** The processing queue, under the test prefix. No worker consumes it. */
  queue: Queue<ProcessVideoJobData>;
  /** Empties the tables, the queue and the rate limiter. Call it in `beforeEach`. */
  reset(): Promise<void>;
  /** Empties the queue, closes the application and removes the test buckets. */
  close(): Promise<void>;
}

export interface VideoTestAppOptions {
  /** Upload limits to use instead of the defaults (64 MiB parts, 10 GiB). */
  videos?: Partial<ConfigType<typeof videosConfig>>;
  /** Storage settings to use instead of the test defaults. */
  storage?: Partial<StorageConfig>;
}

/**
 * The whole application, configured as in `main.ts`, with the storage
 * pointed at the test buckets and the queue at the test prefix.
 */
export async function createVideoTestApp(
  options: VideoTestAppOptions = {},
): Promise<VideoTestApp> {
  const storage = createTestStorageConfig(options.storage);
  // Start from a server without the test buckets, whatever a previous run left.
  await removeTestBuckets(storage);

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue(storage)
    .overrideProvider(queueConfig.KEY)
    .useValue(createTestQueueConfig())
    .overrideProvider(videosConfig.KEY)
    .useValue({ ...videosConfig(), ...options.videos })
    .compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  const dataSource = moduleFixture.get(DataSource);
  const throttlerStorage =
    moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  const queue = moduleFixture.get<Queue<ProcessVideoJobData>>(
    getQueueToken(VIDEO_PROCESSING_QUEUE),
    { strict: false },
  );

  return {
    app,
    dataSource,
    storage,
    queue,
    async reset() {
      await cleanAllTables(dataSource);
      await emptyTestQueue(queue);
      throttlerStorage.storage.clear();
    },
    async close() {
      await emptyTestQueue(queue);
      await app.close();
      await removeTestBuckets(storage);
    },
  };
}

/**
 * Creates a user through the real flow — register, confirm the e-mail, log
 * in — and returns the access token.
 */
export async function registerConfirmAndLogin(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<string> {
  const authService = app.get(AuthService);
  const { mailService } = authService as unknown as {
    mailService: MailService;
  };
  let confirmationToken = '';
  jest
    .spyOn(mailService, 'sendConfirmationEmail')
    .mockImplementationOnce((_email: string, _name: string, token: string) => {
      confirmationToken = token;
      return Promise.resolve();
    });

  await request(app.getHttpServer())
    .post('/auth/register')
    .send({ email, password })
    .expect(201);
  await request(app.getHttpServer())
    .get('/auth/confirm-email')
    .query({ token: confirmationToken })
    .expect(204);
  const login = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(200);

  return (login.body as { access_token: string }).access_token;
}

export interface VideoResponseBody {
  public_id: string;
  title: string;
  original_filename: string;
  content_type: string;
  status: string;
  size_bytes: number;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  container_format: string | null;
  bitrate: number | null;
  frame_rate: number | null;
  thumbnail_url: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateVideoResponseBody extends VideoResponseBody {
  upload: { part_size_bytes: number; part_count: number };
}

export interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

export const VALID_CREATE_VIDEO_BODY = {
  filename: 'Minha Aula.mp4',
  content_type: 'video/mp4',
  size_bytes: 150_000_000,
};

/** Creates a draft with `POST /videos` and returns the response body. */
export async function createDraftVideo(
  app: INestApplication<App>,
  accessToken: string,
  body: object = VALID_CREATE_VIDEO_BODY,
): Promise<CreateVideoResponseBody> {
  const res = await request(app.getHttpServer())
    .post('/videos')
    .set('Authorization', `Bearer ${accessToken}`)
    .send(body)
    .expect(201);
  return res.body as CreateVideoResponseBody;
}

/**
 * Sends one part of a draft the way a browser does: asks the API for the
 * signed URL and sends the bytes to it with a plain `PUT`. Returns the
 * `ETag` header of the storage response.
 */
export async function uploadPart(
  app: INestApplication<App>,
  accessToken: string,
  publicId: string,
  partNumber: number,
  bytes: Buffer<ArrayBuffer>,
): Promise<string> {
  const signed = await request(app.getHttpServer())
    .post(`/videos/${publicId}/upload/part-urls`)
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ part_numbers: [partNumber] })
    .expect(200);
  const { parts } = signed.body as { parts: { url: string }[] };

  const sent = await fetch(parts[0].url, { method: 'PUT', body: bytes });
  if (sent.status !== 200) {
    throw new Error(`The storage server refused the part: ${sent.status}`);
  }
  const etag = sent.headers.get('etag');
  if (!etag) {
    throw new Error('The storage server did not return an ETag');
  }
  return etag;
}
