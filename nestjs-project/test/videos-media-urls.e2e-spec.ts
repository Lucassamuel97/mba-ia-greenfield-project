import request from 'supertest';
import {
  createDraftVideo,
  createVideoTestApp,
  registerConfirmAndLogin,
  uploadPart,
  type ErrorResponseBody,
  type VideoTestApp,
} from './support/video-test-app';

const FIVE_MIB = 5 * 1024 ** 2;

// 1024 bytes that differ from one another, to tell a range from the rest.
const FILE_CONTENT = Buffer.alloc(1024);
FILE_CONTENT.forEach((_, index) => {
  FILE_CONTENT[index] = index % 251;
});

interface MediaUrlBody {
  url: string;
  expires_at: string;
}

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-media-urls', () => {
  let testApp: VideoTestApp;
  // A second instance of the application whose signed URLs last 1 second.
  // It shares the database, the storage and the JWT secret with the first.
  let shortLivedApp: VideoTestApp;

  beforeAll(async () => {
    // Created first: creating an instance starts from empty test buckets.
    shortLivedApp = await createVideoTestApp({
      videos: { uploadPartSizeBytes: FIVE_MIB },
      storage: { downloadUrlExpiresSeconds: 1 },
    });
    testApp = await createVideoTestApp({
      videos: { uploadPartSizeBytes: FIVE_MIB },
    });
  });

  afterAll(async () => {
    // Only the application is closed here: the buckets are shared with the
    // main instance, which removes them when it closes.
    await shortLivedApp?.app.close();
    await testApp?.close();
  });

  beforeEach(async () => {
    await testApp.reset();
  });

  const login = (email = 'owner@example.com') =>
    registerConfirmAndLogin(testApp.app, email);

  async function setStatus(publicId: string, status: string): Promise<void> {
    await testApp.dataSource.query(
      'UPDATE videos SET status = $1 WHERE public_id = $2',
      [status, publicId],
    );
  }

  /** A video whose upload was completed with `FILE_CONTENT`, moved to `ready`. */
  async function createReadyVideo(accessToken: string): Promise<string> {
    const video = await createDraftVideo(testApp.app, accessToken, {
      filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      size_bytes: FILE_CONTENT.length,
    });
    const etag = await uploadPart(
      testApp.app,
      accessToken,
      video.public_id,
      1,
      FILE_CONTENT,
    );
    await request(testApp.app.getHttpServer())
      .post(`/videos/${video.public_id}/upload/complete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ parts: [{ part_number: 1, etag }] })
      .expect(200);
    await setStatus(video.public_id, 'ready');
    return video.public_id;
  }

  const getMediaUrl = (
    route: 'playback-url' | 'download-url',
    publicId: string,
    accessToken?: string,
    target: VideoTestApp = testApp,
  ) => {
    const req = request(target.app.getHttpServer()).get(
      `/videos/${publicId}/${route}`,
    );
    return accessToken
      ? req.set('Authorization', `Bearer ${accessToken}`)
      : req;
  };

  // 1. GET /videos/:publicId/playback-url

  test('devolve-url-assinada-de-reproducao', async () => {
    const accessToken = await login();
    const publicId = await createReadyVideo(accessToken);

    const res = await getMediaUrl('playback-url', publicId, accessToken).expect(
      200,
    );

    expect(res.headers.location).toBeUndefined();
    const body = bodyOf<MediaUrlBody>(res);
    expect(typeof body.url).toBe('string');
    expect(body.url.length).toBeGreaterThan(0);
    expect(new Date(body.expires_at).toISOString()).toBe(body.expires_at);
    expect(new Date(body.expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  test('storage-atende-range-com-206', async () => {
    const accessToken = await login();
    const publicId = await createReadyVideo(accessToken);
    const res = await getMediaUrl('playback-url', publicId, accessToken).expect(
      200,
    );

    const ranged = await fetch(bodyOf<MediaUrlBody>(res).url, {
      headers: { Range: 'bytes=0-99' },
    });

    expect(ranged.status).toBe(206);
    const bytes = Buffer.from(await ranged.arrayBuffer());
    expect(bytes).toHaveLength(100);
    expect(bytes.equals(FILE_CONTENT.subarray(0, 100))).toBe(true);
    expect(ranged.headers.get('content-range')).toMatch(/^bytes 0-99\//);
    expect(ranged.headers.get('content-type')).toBe('video/mp4');
  });

  // 2. GET /videos/:publicId/download-url

  test('devolve-url-que-forca-o-download', async () => {
    const accessToken = await login();
    const publicId = await createReadyVideo(accessToken);

    const res = await getMediaUrl('download-url', publicId, accessToken).expect(
      200,
    );

    const body = bodyOf<MediaUrlBody>(res);
    expect(body.url.length).toBeGreaterThan(0);
    expect(new Date(body.expires_at).getTime()).toBeGreaterThan(Date.now());

    const downloaded = await fetch(body.url);

    expect(downloaded.status).toBe(200);
    const bytes = Buffer.from(await downloaded.arrayBuffer());
    expect(bytes.equals(FILE_CONTENT)).toBe(true);
    const disposition = downloaded.headers.get('content-disposition');
    expect(disposition).toContain('attachment');
    expect(disposition).toContain('Minha Aula.mp4');
  });

  // 3. Regras comuns às duas rotas

  test('url-deixa-de-valer-apos-expirar', async () => {
    const accessToken = await login();
    const publicId = await createReadyVideo(accessToken);

    const playback = await getMediaUrl(
      'playback-url',
      publicId,
      accessToken,
      shortLivedApp,
    ).expect(200);
    const download = await getMediaUrl(
      'download-url',
      publicId,
      accessToken,
      shortLivedApp,
    ).expect(200);

    const urls = [
      bodyOf<MediaUrlBody>(playback),
      bodyOf<MediaUrlBody>(download),
    ];
    const lastExpiry = Math.max(
      ...urls.map(({ expires_at }) => new Date(expires_at).getTime()),
    );
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, lastExpiry - Date.now()) + 1500),
    );

    for (const { url } of urls) {
      expect((await fetch(url)).status).toBe(403);
    }
  }, 15_000);

  test('rejeita-video-que-nao-esta-pronto', async () => {
    const accessToken = await login();
    const publicIds: string[] = [];
    for (const status of ['draft', 'processing', 'error']) {
      const video = await createDraftVideo(testApp.app, accessToken, {
        filename: 'Minha Aula.mp4',
        content_type: 'video/mp4',
        size_bytes: FILE_CONTENT.length,
      });
      await setStatus(video.public_id, status);
      publicIds.push(video.public_id);
    }

    for (const publicId of publicIds) {
      const res = await getMediaUrl(
        'playback-url',
        publicId,
        accessToken,
      ).expect(409);

      expect(bodyOf<ErrorResponseBody>(res)).toEqual({
        statusCode: 409,
        error: 'VIDEO_NOT_READY',
        message: 'Video is not ready',
      });
    }

    for (const publicId of publicIds) {
      const res = await getMediaUrl(
        'download-url',
        publicId,
        accessToken,
      ).expect(409);

      expect(bodyOf<ErrorResponseBody>(res).error).toBe('VIDEO_NOT_READY');
    }
  });

  test('restringe-as-rotas-ao-dono', async () => {
    const ownerToken = await login('owner@example.com');
    const otherToken = await login('other@example.com');
    const publicId = await createReadyVideo(ownerToken);

    for (const route of ['playback-url', 'download-url'] as const) {
      const res = await getMediaUrl(route, publicId, otherToken).expect(404);

      expect(bodyOf<ErrorResponseBody>(res).error).toBe('VIDEO_NOT_FOUND');
    }

    for (const route of ['playback-url', 'download-url'] as const) {
      await getMediaUrl(route, publicId).expect(401);
    }
  });
});
