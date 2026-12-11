import {
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  S3ServiceException,
  type S3Client,
} from '@aws-sdk/client-s3';
import request from 'supertest';
import { originalObjectKey } from '../src/storage/storage.constants';
import { createTestS3Client } from '../src/test/storage';
import {
  createDraftVideo,
  createVideoTestApp,
  registerConfirmAndLogin,
  uploadPart,
  type ErrorResponseBody,
  type VideoResponseBody,
  type VideoTestApp,
} from './support/video-test-app';

const FIVE_MIB = 5 * 1024 ** 2;
const ONE_MIB = 1024 ** 2;

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-upload-complete', () => {
  let testApp: VideoTestApp;
  let s3: S3Client;

  beforeAll(async () => {
    testApp = await createVideoTestApp({
      videos: { uploadPartSizeBytes: FIVE_MIB, maxSizeBytes: ONE_MIB },
    });
    s3 = createTestS3Client(testApp.storage);
  });

  afterAll(async () => {
    s3?.destroy();
    await testApp?.close();
  });

  beforeEach(async () => {
    await testApp.reset();
  });

  const login = (email = 'owner@example.com') =>
    registerConfirmAndLogin(testApp.app, email);

  /** A draft declaring 1024 bytes whose part 1 was sent with `partBytes`. */
  async function createVideoWithPartSent(
    accessToken: string,
    partBytes = 1024,
  ): Promise<{ publicId: string; etag: string }> {
    const video = await createDraftVideo(testApp.app, accessToken, {
      filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
    });
    const etag = await uploadPart(
      testApp.app,
      accessToken,
      video.public_id,
      1,
      Buffer.alloc(partBytes, 1),
    );
    return { publicId: video.public_id, etag };
  }

  const completeUpload = (
    accessToken: string,
    publicId: string,
    parts: { part_number: number; etag: string }[],
  ) =>
    request(testApp.app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ parts });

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

  /** Size of the stored object, or `null` when there is none. */
  async function storedObjectSize(key: string): Promise<number | null> {
    try {
      const head = await s3.send(
        new HeadObjectCommand({
          Bucket: testApp.storage.videosBucket,
          Key: key,
        }),
      );
      return head.ContentLength ?? null;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      ) {
        return null;
      }
      throw error;
    }
  }

  async function uploadsInProgress(key: string): Promise<number> {
    const listing = await s3.send(
      new ListMultipartUploadsCommand({
        Bucket: testApp.storage.videosBucket,
        Prefix: key,
      }),
    );
    return (listing.Uploads ?? []).length;
  }

  // 1. POST /videos/:publicId/upload/complete

  test('conclui-upload-e-leva-o-video-a-processing', async () => {
    const accessToken = await login();
    const { publicId, etag } = await createVideoWithPartSent(accessToken);

    const res = await completeUpload(accessToken, publicId, [
      { part_number: 1, etag },
    ]).expect(200);

    const body = bodyOf<VideoResponseBody>(res);
    expect(body.status).toBe('processing');
    expect(body.size_bytes).toBe(1024);
    expect(body).not.toHaveProperty('upload');

    const key = originalObjectKey(await videoIdOf(publicId));
    expect(await storedObjectSize(key)).toBe(1024);

    const current = await getVideo(accessToken, publicId).expect(200);

    expect(bodyOf<VideoResponseBody>(current).status).toBe('processing');
  });

  test('publica-o-job-de-processamento', async () => {
    const accessToken = await login();
    const { publicId, etag } = await createVideoWithPartSent(accessToken);

    await completeUpload(accessToken, publicId, [
      { part_number: 1, etag },
    ]).expect(200);

    const videoId = await videoIdOf(publicId);
    const job = await testApp.queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.name).toBe('process-video');
    expect(job!.data).toEqual({ videoId });
  });

  test('repeticao-nao-duplica-o-job', async () => {
    const accessToken = await login();
    const { publicId, etag } = await createVideoWithPartSent(accessToken);
    const parts = [{ part_number: 1, etag }];

    const first = await completeUpload(accessToken, publicId, parts).expect(
      200,
    );
    const second = await completeUpload(accessToken, publicId, parts).expect(
      200,
    );

    expect(bodyOf<VideoResponseBody>(first).status).toBe('processing');
    expect(bodyOf<VideoResponseBody>(second).status).toBe('processing');

    const videoId = await videoIdOf(publicId);
    const jobs = await testApp.queue.getJobs();
    expect(jobs.map((job) => job.id)).toEqual([videoId]);
  });

  test('rejeita-etag-divergente', async () => {
    const accessToken = await login();
    const { publicId } = await createVideoWithPartSent(accessToken);

    const res = await completeUpload(accessToken, publicId, [
      { part_number: 1, etag: '"00000000000000000000000000000000"' },
    ]).expect(422);

    expect(bodyOf<ErrorResponseBody>(res)).toEqual({
      statusCode: 422,
      error: 'INVALID_UPLOAD_PARTS',
      message: 'Upload parts are invalid',
    });

    const current = await getVideo(accessToken, publicId).expect(200);

    expect(bodyOf<VideoResponseBody>(current).status).toBe('draft');
    expect(await testApp.queue.getJobs()).toHaveLength(0);
  });

  test('rejeita-tamanho-real-acima-do-limite', async () => {
    const accessToken = await login();
    const { publicId, etag } = await createVideoWithPartSent(
      accessToken,
      2 * ONE_MIB,
    );
    const key = originalObjectKey(await videoIdOf(publicId));

    const res = await completeUpload(accessToken, publicId, [
      { part_number: 1, etag },
    ]).expect(422);

    expect(bodyOf<ErrorResponseBody>(res)).toEqual({
      statusCode: 422,
      error: 'VIDEO_TOO_LARGE',
      message: 'Video exceeds the maximum allowed size',
    });

    const gone = await getVideo(accessToken, publicId).expect(404);

    expect(bodyOf<ErrorResponseBody>(gone).error).toBe('VIDEO_NOT_FOUND');
    expect(await storedObjectSize(key)).toBeNull();
    expect(await uploadsInProgress(key)).toBe(0);
    expect(await testApp.queue.getJobs()).toHaveLength(0);
  });

  test('rejeita-body-invalido', async () => {
    const accessToken = await login();
    const { publicId } = await createVideoWithPartSent(accessToken);

    const res = await completeUpload(accessToken, publicId, []).expect(400);

    expect(bodyOf<ErrorResponseBody>(res).error).toBe('VALIDATION_ERROR');
  });

  test('restringe-a-rota-ao-dono', async () => {
    const ownerToken = await login('owner@example.com');
    const otherToken = await login('other@example.com');
    const { publicId, etag } = await createVideoWithPartSent(ownerToken);
    const parts = [{ part_number: 1, etag }];

    const res = await completeUpload(otherToken, publicId, parts).expect(404);

    expect(bodyOf<ErrorResponseBody>(res).error).toBe('VIDEO_NOT_FOUND');

    const current = await getVideo(ownerToken, publicId).expect(200);

    expect(bodyOf<VideoResponseBody>(current).status).toBe('draft');

    await request(testApp.app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .send({ parts })
      .expect(401);
  });
});
