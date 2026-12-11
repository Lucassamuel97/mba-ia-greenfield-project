import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import request from 'supertest';
import { thumbnailObjectKey } from '../src/storage/storage.constants';
import { createTestS3Client } from '../src/test/storage';
import {
  createDraftVideo,
  createVideoTestApp,
  registerConfirmAndLogin,
  VALID_CREATE_VIDEO_BODY,
  type ErrorResponseBody,
  type VideoResponseBody,
  type VideoTestApp,
} from './support/video-test-app';

// The smallest byte sequence that starts and ends like a JPEG file.
const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

const VIDEO_NOT_FOUND_BODY: ErrorResponseBody = {
  statusCode: 404,
  error: 'VIDEO_NOT_FOUND',
  message: 'Video not found',
};

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-get', () => {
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

  const getVideo = (accessToken: string, publicId: string) =>
    request(testApp.app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${accessToken}`);

  async function videoIdOf(publicId: string): Promise<string> {
    const rows: { id: string }[] = await testApp.dataSource.query(
      'SELECT id FROM videos WHERE public_id = $1',
      [publicId],
    );
    return rows[0].id;
  }

  // 1. GET /videos/:publicId

  test('dono-consulta-rascunho', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );
    const created = await createDraftVideo(testApp.app, accessToken);

    const res = await getVideo(accessToken, created.public_id).expect(200);

    const body = bodyOf<VideoResponseBody>(res);
    expect(body.public_id).toBe(created.public_id);
    expect(body.status).toBe('draft');
    expect(body.title).toBe('Minha Aula');
    expect(body.original_filename).toBe(VALID_CREATE_VIDEO_BODY.filename);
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
    expect(body).not.toHaveProperty('upload');
  });

  test('outro-usuario-recebe-404', async () => {
    const ownerToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );
    const otherToken = await registerConfirmAndLogin(
      testApp.app,
      'other@example.com',
    );
    const created = await createDraftVideo(testApp.app, ownerToken);

    const notOwned = await getVideo(otherToken, created.public_id).expect(404);

    expect(bodyOf<ErrorResponseBody>(notOwned)).toEqual(VIDEO_NOT_FOUND_BODY);

    const missing = await getVideo(otherToken, 'naoExiste00').expect(404);

    expect(bodyOf<ErrorResponseBody>(missing)).toEqual(
      bodyOf<ErrorResponseBody>(notOwned),
    );
  });

  test('rejeita-requisicao-sem-token', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );
    const created = await createDraftVideo(testApp.app, accessToken);

    await request(testApp.app.getHttpServer())
      .get(`/videos/${created.public_id}`)
      .expect(401);
  });

  test('thumbnail-url-publica', async () => {
    const accessToken = await registerConfirmAndLogin(
      testApp.app,
      'owner@example.com',
    );
    const created = await createDraftVideo(testApp.app, accessToken);
    const videoId = await videoIdOf(created.public_id);
    const thumbnailKey = thumbnailObjectKey(videoId);
    await s3.send(
      new PutObjectCommand({
        Bucket: testApp.storage.thumbnailsBucket,
        Key: thumbnailKey,
        Body: TINY_JPEG,
        ContentType: 'image/jpeg',
      }),
    );
    await testApp.dataSource.query(
      "UPDATE videos SET thumbnail_key = $1, status = 'ready' WHERE id = $2",
      [thumbnailKey, videoId],
    );

    const res = await getVideo(accessToken, created.public_id).expect(200);

    const body = bodyOf<VideoResponseBody>(res);
    expect(body.status).toBe('ready');
    expect(body.thumbnail_url).toEqual(expect.any(String));

    const thumbnail = await fetch(body.thumbnail_url!);

    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await thumbnail.arrayBuffer())).toEqual(TINY_JPEG);
  });
});
