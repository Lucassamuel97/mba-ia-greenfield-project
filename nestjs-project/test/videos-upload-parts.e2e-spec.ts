import request from 'supertest';
import {
  createDraftVideo,
  createVideoTestApp,
  registerConfirmAndLogin,
  type ErrorResponseBody,
  type VideoTestApp,
} from './support/video-test-app';

interface PartUrlsResponseBody {
  parts: { part_number: number; url: string }[];
  expires_at: string;
}

interface UploadPartsResponseBody {
  part_size_bytes: number;
  part_count: number;
  parts: { part_number: number; size_bytes: number; etag: string }[];
}

const FIVE_MIB = 5 * 1024 ** 2;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-upload-parts', () => {
  let testApp: VideoTestApp;

  beforeAll(async () => {
    testApp = await createVideoTestApp({
      videos: { uploadPartSizeBytes: FIVE_MIB },
    });
  });

  afterAll(async () => {
    await testApp?.close();
  });

  beforeEach(async () => {
    await testApp.reset();
  });

  const login = (email = 'owner@example.com') =>
    registerConfirmAndLogin(testApp.app, email);

  const createVideo = (accessToken: string, sizeBytes: number) =>
    createDraftVideo(testApp.app, accessToken, {
      filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      size_bytes: sizeBytes,
    });

  const signParts = (
    accessToken: string,
    publicId: string,
    partNumbers: number[],
  ) =>
    request(testApp.app.getHttpServer())
      .post(`/videos/${publicId}/upload/part-urls`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ part_numbers: partNumbers });

  const listParts = (accessToken: string, publicId: string) =>
    request(testApp.app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .set('Authorization', `Bearer ${accessToken}`);

  /** Sends a part the way a browser does: a plain PUT, with no credentials. */
  const sendPart = (url: string, bytes: Buffer<ArrayBuffer>) =>
    fetch(url, { method: 'PUT', body: bytes });

  // 1. POST /videos/:publicId/upload/part-urls

  test('assina-urls-das-partes-pedidas', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken, 6_291_456);

    const res = await signParts(accessToken, video.public_id, [1, 2]).expect(
      200,
    );

    const body = bodyOf<PartUrlsResponseBody>(res);
    expect(body.parts).toHaveLength(2);
    expect(body.parts.map((part) => part.part_number)).toEqual([1, 2]);
    for (const part of body.parts) {
      expect(part.url).toEqual(expect.any(String));
      expect(part.url.length).toBeGreaterThan(0);
    }
    expect(body.expires_at).toMatch(ISO_8601);
    expect(new Date(body.expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  test('url-assinada-aceita-o-envio-da-parte', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken, 1024);

    const res = await signParts(accessToken, video.public_id, [1]).expect(200);

    const { parts } = bodyOf<PartUrlsResponseBody>(res);
    expect(parts).toHaveLength(1);

    const sent = await sendPart(parts[0].url, Buffer.alloc(1024, 1));

    expect(sent.status).toBe(200);
    expect(sent.headers.get('etag')).toBeTruthy();
  });

  test('rejeita-numero-de-parte-fora-do-intervalo', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken, 1024);
    expect(video.upload.part_count).toBe(1);

    const res = await signParts(accessToken, video.public_id, [2]).expect(422);

    expect(bodyOf<ErrorResponseBody>(res)).toEqual({
      statusCode: 422,
      error: 'INVALID_UPLOAD_PARTS',
      message: 'Upload parts are invalid',
    });
  });

  test('rejeita-body-invalido', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken, 6_291_456);

    const empty = await signParts(accessToken, video.public_id, []).expect(400);

    expect(bodyOf<ErrorResponseBody>(empty).error).toBe('VALIDATION_ERROR');

    const repeated = await signParts(
      accessToken,
      video.public_id,
      [1, 1],
    ).expect(400);

    expect(bodyOf<ErrorResponseBody>(repeated).error).toBe('VALIDATION_ERROR');
  });

  // 2. GET /videos/:publicId/upload/parts

  test('lista-partes-antes-e-depois-do-envio', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken, 1024);

    const before = await listParts(accessToken, video.public_id).expect(200);

    expect(bodyOf<UploadPartsResponseBody>(before)).toEqual({
      parts: [],
      part_size_bytes: 5_242_880,
      part_count: 1,
    });

    const signed = await signParts(accessToken, video.public_id, [1]).expect(
      200,
    );
    const sent = await sendPart(
      bodyOf<PartUrlsResponseBody>(signed).parts[0].url,
      Buffer.alloc(1024, 1),
    );
    expect(sent.status).toBe(200);
    const etag = sent.headers.get('etag');

    const after = await listParts(accessToken, video.public_id).expect(200);

    expect(bodyOf<UploadPartsResponseBody>(after).parts).toEqual([
      { part_number: 1, size_bytes: 1024, etag },
    ]);
  });

  // 3. Regras comuns às duas rotas

  test('rejeita-video-fora-de-draft', async () => {
    const accessToken = await login();
    const video = await createVideo(accessToken, 1024);
    await testApp.dataSource.query(
      "UPDATE videos SET status = 'processing' WHERE public_id = $1",
      [video.public_id],
    );

    const sign = await signParts(accessToken, video.public_id, [1]).expect(409);

    expect(bodyOf<ErrorResponseBody>(sign)).toEqual({
      statusCode: 409,
      error: 'UPLOAD_NOT_IN_PROGRESS',
      message: 'Video upload is not in progress',
    });

    const list = await listParts(accessToken, video.public_id).expect(409);

    expect(bodyOf<ErrorResponseBody>(list).error).toBe(
      'UPLOAD_NOT_IN_PROGRESS',
    );
  });

  test('restringe-as-rotas-ao-dono', async () => {
    const ownerToken = await login('owner@example.com');
    const otherToken = await login('other@example.com');
    const video = await createVideo(ownerToken, 1024);

    const sign = await signParts(otherToken, video.public_id, [1]).expect(404);

    expect(bodyOf<ErrorResponseBody>(sign).error).toBe('VIDEO_NOT_FOUND');

    const list = await listParts(otherToken, video.public_id).expect(404);

    expect(bodyOf<ErrorResponseBody>(list).error).toBe('VIDEO_NOT_FOUND');

    await request(testApp.app.getHttpServer())
      .post(`/videos/${video.public_id}/upload/part-urls`)
      .send({ part_numbers: [1] })
      .expect(401);
    await request(testApp.app.getHttpServer())
      .get(`/videos/${video.public_id}/upload/parts`)
      .expect(401);
  });
});
