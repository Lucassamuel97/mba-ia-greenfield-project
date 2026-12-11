import {
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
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

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-upload-abort', () => {
  let testApp: VideoTestApp;
  let s3: S3Client;

  beforeAll(async () => {
    testApp = await createVideoTestApp({
      videos: { uploadPartSizeBytes: FIVE_MIB },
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

  const createVideo = (accessToken: string) =>
    createDraftVideo(testApp.app, accessToken, {
      filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
    });

  const abortUpload = (accessToken: string, publicId: string) =>
    request(testApp.app.getHttpServer())
      .delete(`/videos/${publicId}/upload`)
      .set('Authorization', `Bearer ${accessToken}`);

  const getVideo = (accessToken: string, publicId: string) =>
    request(testApp.app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${accessToken}`);

  async function countVideos(): Promise<number> {
    const rows: { count: string }[] = await testApp.dataSource.query(
      'SELECT COUNT(*) AS count FROM videos',
    );
    return Number(rows[0].count);
  }

  /** The S3 error code of a request expected to fail, or `null` if it succeeds. */
  async function storageErrorOf(
    operation: () => Promise<unknown>,
  ): Promise<{ name: string; status: number | undefined } | null> {
    try {
      await operation();
      return null;
    } catch (error) {
      if (error instanceof S3ServiceException) {
        return { name: error.name, status: error.$metadata.httpStatusCode };
      }
      throw error;
    }
  }

  // 1. DELETE /videos/:publicId/upload

  test('cancela-upload-e-apaga-o-rascunho', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken);

    const res = await abortUpload(accessToken, video.public_id).expect(204);

    expect(res.text).toBe('');
    expect(res.body).toEqual({});

    const gone = await getVideo(accessToken, video.public_id).expect(404);

    expect(bodyOf<ErrorResponseBody>(gone).error).toBe('VIDEO_NOT_FOUND');
    expect(await countVideos()).toBe(0);
  });

  test('descarta-as-partes-ja-enviadas', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken);
    // uploadPart fails unless the storage answers 200 to the part.
    await uploadPart(
      testApp.app,
      accessToken,
      video.public_id,
      1,
      Buffer.alloc(1024, 1),
    );
    const rows: { id: string; upload_id: string }[] =
      await testApp.dataSource.query(
        'SELECT id, upload_id FROM videos WHERE public_id = $1',
        [video.public_id],
      );
    const [{ id, upload_id: uploadId }] = rows;
    const key = originalObjectKey(id);
    const bucket = testApp.storage.videosBucket;

    await abortUpload(accessToken, video.public_id).expect(204);

    const uploads = await s3.send(
      new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: key }),
    );
    expect(uploads.Uploads ?? []).toEqual([]);

    const listParts = await storageErrorOf(() =>
      s3.send(
        new ListPartsCommand({ Bucket: bucket, Key: key, UploadId: uploadId }),
      ),
    );
    expect(listParts).toEqual({ name: 'NoSuchUpload', status: 404 });

    const headObject = await storageErrorOf(() =>
      s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })),
    );
    expect(headObject?.status).toBe(404);
  });

  test('rejeita-video-fora-de-draft', async () => {
    const accessToken = await login();
    const statuses = ['processing', 'ready', 'error'];
    const publicIds: string[] = [];
    for (const status of statuses) {
      const video = await createVideo(accessToken);
      await testApp.dataSource.query(
        'UPDATE videos SET status = $1 WHERE public_id = $2',
        [status, video.public_id],
      );
      publicIds.push(video.public_id);
    }

    for (const publicId of publicIds) {
      const res = await abortUpload(accessToken, publicId).expect(409);

      expect(bodyOf<ErrorResponseBody>(res)).toEqual({
        statusCode: 409,
        error: 'UPLOAD_NOT_IN_PROGRESS',
        message: 'Video upload is not in progress',
      });
    }

    for (const [index, publicId] of publicIds.entries()) {
      const current = await getVideo(accessToken, publicId).expect(200);

      expect(bodyOf<VideoResponseBody>(current).status).toBe(statuses[index]);
    }
  });

  test('restringe-a-rota-ao-dono', async () => {
    const ownerToken = await login('owner@example.com');
    const otherToken = await login('other@example.com');
    const video = await createVideo(ownerToken);

    const res = await abortUpload(otherToken, video.public_id).expect(404);

    expect(bodyOf<ErrorResponseBody>(res).error).toBe('VIDEO_NOT_FOUND');

    const stillThere = await getVideo(ownerToken, video.public_id).expect(200);

    expect(bodyOf<VideoResponseBody>(stillThere).status).toBe('draft');

    await request(testApp.app.getHttpServer())
      .delete(`/videos/${video.public_id}/upload`)
      .expect(401);

    expect(await countVideos()).toBe(1);
  });
});
