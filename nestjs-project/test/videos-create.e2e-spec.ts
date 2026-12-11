import { ListPartsCommand, type S3Client } from '@aws-sdk/client-s3';
import request from 'supertest';
import { originalObjectKey } from '../src/storage/storage.constants';
import { createTestS3Client } from '../src/test/storage';
import {
  createVideoTestApp,
  registerConfirmAndLogin,
  type VideoTestApp,
} from './support/video-test-app';

interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface CreateVideoResponseBody {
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
  upload: { part_size_bytes: number; part_count: number };
}

interface VideoRow {
  id: string;
  channel_id: string;
  status: string;
  upload_id: string | null;
}

const VALID_BODY = {
  filename: 'Minha Aula.mp4',
  content_type: 'video/mp4',
  size_bytes: 150_000_000,
};

const TEN_GIB = 10_737_418_240;

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-create', () => {
  let testApp: VideoTestApp;
  let s3: S3Client;

  beforeAll(async () => {
    testApp = await createVideoTestApp();
    s3 = createTestS3Client(testApp.storage);
  });

  afterAll(async () => {
    s3?.destroy();
    await testApp?.close();
  });

  beforeEach(async () => {
    await testApp.reset();
  });

  const createVideo = (accessToken: string, body: object) =>
    request(testApp.app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body);

  async function findVideoRow(publicId: string): Promise<VideoRow | undefined> {
    const rows: VideoRow[] = await testApp.dataSource.query(
      'SELECT id, channel_id, status, upload_id FROM videos WHERE public_id = $1',
      [publicId],
    );
    return rows[0];
  }

  async function countVideos(): Promise<number> {
    const rows: { count: string }[] = await testApp.dataSource.query(
      'SELECT COUNT(*) AS count FROM videos',
    );
    return Number(rows[0].count);
  }

  async function channelIdOf(email: string): Promise<string> {
    const rows: { id: string }[] = await testApp.dataSource.query(
      'SELECT c.id FROM channels c JOIN users u ON u.id = c.user_id WHERE u.email = $1',
      [email],
    );
    return rows[0].id;
  }

  // 1. POST /videos

  test('cria-rascunho-e-devolve-plano-de-upload', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );
    await registerConfirmAndLogin(testApp.app, 'other@example.com');

    const res = await createVideo(accessToken, VALID_BODY).expect(201);

    const body = bodyOf<CreateVideoResponseBody>(res);
    expect(body.status).toBe('draft');
    expect(body.title).toBe('Minha Aula');
    expect(body.original_filename).toBe('Minha Aula.mp4');
    expect(body.content_type).toBe('video/mp4');
    expect(body.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(body.upload).toEqual({ part_size_bytes: 67_108_864, part_count: 3 });
    expect(body.size_bytes).toBe(150_000_000);
    expect(body).toMatchObject({
      duration_seconds: null,
      width: null,
      height: null,
      video_codec: null,
      audio_codec: null,
      container_format: null,
      bitrate: null,
      frame_rate: null,
      thumbnail_url: null,
      failure_reason: null,
    });
    expect(body).not.toHaveProperty('id');
    expect(body).not.toHaveProperty('channel_id');

    const row = await findVideoRow(body.public_id);
    expect(row).toBeDefined();
    expect(row!.status).toBe('draft');
    expect(row!.channel_id).toBe(await channelIdOf('owner@example.com'));
  });

  test('inicia-multipart-upload-no-storage', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );

    const res = await createVideo(accessToken, VALID_BODY).expect(201);

    const row = await findVideoRow(
      bodyOf<CreateVideoResponseBody>(res).public_id,
    );
    expect(row!.upload_id).toEqual(expect.any(String));
    // The storage answers only for an upload that exists; an unknown upload
    // id makes this call fail with NoSuchUpload.
    const listing = await s3.send(
      new ListPartsCommand({
        Bucket: testApp.storage.videosBucket,
        Key: originalObjectKey(row!.id),
        UploadId: row!.upload_id!,
      }),
    );
    expect(listing.UploadId).toBe(row!.upload_id);
    expect(listing.Parts ?? []).toEqual([]);
  });

  test('rejeita-tipo-nao-suportado', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );

    const res = await createVideo(accessToken, {
      filename: 'clip.mov',
      content_type: 'video/quicktime',
      size_bytes: 1024,
    }).expect(422);

    expect(bodyOf<ErrorResponseBody>(res)).toEqual({
      statusCode: 422,
      error: 'UNSUPPORTED_VIDEO_TYPE',
      message: 'Video content type is not supported',
    });
    expect(await countVideos()).toBe(0);
  });

  test('rejeita-tamanho-acima-do-limite', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );

    const tooLarge = await createVideo(accessToken, {
      filename: 'grande.mp4',
      content_type: 'video/mp4',
      size_bytes: TEN_GIB + 1,
    }).expect(422);

    expect(bodyOf<ErrorResponseBody>(tooLarge).error).toBe('VIDEO_TOO_LARGE');
    expect(await countVideos()).toBe(0);

    const atLimit = await createVideo(accessToken, {
      filename: 'grande.mp4',
      content_type: 'video/mp4',
      size_bytes: TEN_GIB,
    }).expect(201);

    expect(bodyOf<CreateVideoResponseBody>(atLimit).upload.part_count).toBe(
      160,
    );
  });

  test('rejeita-body-invalido', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );

    const res = await createVideo(accessToken, {
      content_type: 'video/mp4',
      size_bytes: 150_000_000,
    }).expect(400);

    const body = bodyOf<ErrorResponseBody>(res);
    expect(body.error).toBe('VALIDATION_ERROR');
    expect(Array.isArray(body.message)).toBe(true);
    expect(body.message.length).toBeGreaterThan(0);
    expect(await countVideos()).toBe(0);
  });

  test('rejeita-requisicao-sem-token', async () => {
    await request(testApp.app.getHttpServer())
      .post('/videos')
      .send(VALID_BODY)
      .expect(401);

    expect(await countVideos()).toBe(0);
  });

  test('gera-public-id-distinto-por-video', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );

    const first = await createVideo(accessToken, VALID_BODY).expect(201);
    const second = await createVideo(accessToken, VALID_BODY).expect(201);

    expect(bodyOf<CreateVideoResponseBody>(second).public_id).not.toBe(
      bodyOf<CreateVideoResponseBody>(first).public_id,
    );
  });
});
