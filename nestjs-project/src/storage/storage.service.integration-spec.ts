import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { createTestStorageConfig, removeTestBuckets } from '../test/storage';
import type { StorageConfig } from './s3-client.factory';
import { originalObjectKey, thumbnailObjectKey } from './storage.constants';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIN_PART_SIZE_BYTES = 5 * 1024 * 1024;

// What `fetch` accepts as a request body: a buffer over a plain ArrayBuffer.
type TestBytes = Buffer<ArrayBuffer>;

async function createStorageModule(
  config: StorageConfig,
): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue(config)
    .compile();
}

/** Deterministic content, so a byte range can be compared with its source. */
function patternedBytes(length: number): TestBytes {
  return Buffer.from(Array.from({ length }, (_, index) => index % 251));
}

describe('StorageService (integration)', () => {
  const config = createTestStorageConfig();
  let module: TestingModule;
  let storage: StorageService;
  let videoCounter = 0;

  /** A new key per test, so tests never see each other's uploads. */
  const nextKey = () => originalObjectKey(`video-${++videoCounter}`);

  /** Sends one part the way a browser would: a plain PUT to the signed URL. */
  async function sendPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: TestBytes,
  ): Promise<string> {
    const { url } = await storage.presignUploadPart(key, uploadId, partNumber);
    const response = await fetch(url, { method: 'PUT', body });
    expect(response.status).toBe(200);

    const etag = response.headers.get('etag');
    expect(etag).toBeTruthy();
    return etag!;
  }

  async function storeObject(
    key: string,
    body: TestBytes,
    contentType = 'video/mp4',
  ): Promise<void> {
    const uploadId = await storage.createMultipartUpload(key, contentType);
    const etag = await sendPart(key, uploadId, 1, body);
    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag },
    ]);
  }

  beforeAll(async () => {
    await removeTestBuckets(config);
    module = await createStorageModule(config);
    // init() runs the bootstrap that creates the test buckets.
    await module.init();
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await module?.close();
    await removeTestBuckets(config);
  });

  describe('multipart upload', () => {
    it('should assemble the parts sent to the signed URLs into one object', async () => {
      const key = nextKey();
      const firstPart = Buffer.alloc(MIN_PART_SIZE_BYTES, 1);
      const lastPart = Buffer.alloc(1024, 2);

      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const firstEtag = await sendPart(key, uploadId, 1, firstPart);
      const lastEtag = await sendPart(key, uploadId, 2, lastPart);

      expect(await storage.listParts(key, uploadId)).toEqual([
        { partNumber: 1, sizeBytes: MIN_PART_SIZE_BYTES, etag: firstEtag },
        { partNumber: 2, sizeBytes: 1024, etag: lastEtag },
      ]);
      expect(await storage.objectExists(key)).toBe(false);

      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: firstEtag },
        { partNumber: 2, etag: lastEtag },
      ]);

      expect(await storage.objectExists(key)).toBe(true);
      expect(await storage.getObjectSize(key)).toBe(MIN_PART_SIZE_BYTES + 1024);
    }, 30000);

    it('should list every part when the listing spans several pages', async () => {
      const key = nextKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      for (const partNumber of [1, 2, 3]) {
        await sendPart(key, uploadId, partNumber, Buffer.alloc(16, partNumber));
      }

      const parts = await storage.listParts(key, uploadId, 2);

      expect(parts.map((part) => part.partNumber)).toEqual([1, 2, 3]);
      expect(parts.every((part) => part.sizeBytes === 16)).toBe(true);
    });

    it('should leave no object and no parts after an abort', async () => {
      const key = nextKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      await sendPart(key, uploadId, 1, Buffer.alloc(1024, 1));

      await storage.abortMultipartUpload(key, uploadId);

      expect(await storage.objectExists(key)).toBe(false);
      await expect(storage.listParts(key, uploadId)).rejects.toBeInstanceOf(
        StorageUploadNotFoundError,
      );
    });

    it('should reject a part list whose etag does not match the stored part', async () => {
      const key = nextKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      await sendPart(key, uploadId, 1, Buffer.alloc(1024, 1));

      await expect(
        storage.completeMultipartUpload(key, uploadId, [
          { partNumber: 1, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toBeInstanceOf(StorageInvalidPartsError);

      // The refusal destroys nothing: the upload can still be completed.
      expect(await storage.objectExists(key)).toBe(false);
      expect(await storage.listParts(key, uploadId)).toHaveLength(1);
    });

    it('should reject an empty part list without calling the storage', async () => {
      await expect(
        storage.completeMultipartUpload(nextKey(), 'any-upload-id', []),
      ).rejects.toBeInstanceOf(StorageInvalidPartsError);
    });

    it('should report an upload that does not exist', async () => {
      const key = nextKey();

      await expect(
        storage.listParts(key, 'missing-upload-id'),
      ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
      await expect(
        storage.completeMultipartUpload(key, 'missing-upload-id', [
          { partNumber: 1, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
    });
  });

  describe('signed download URLs', () => {
    it('should serve a byte range with 206', async () => {
      const key = nextKey();
      const content = patternedBytes(1024);
      await storeObject(key, content);

      const { url, expiresAt } = await storage.presignDownload(key, {
        audience: 'client',
      });
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });

      expect(response.status).toBe(206);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        content.subarray(0, 100),
      );
      expect(response.headers.get('content-range')).toBe('bytes 0-99/1024');
      expect(response.headers.get('content-type')).toBe('video/mp4');
      expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('should force a download under the given file name', async () => {
      const key = nextKey();
      const content = patternedBytes(256);
      await storeObject(key, content);

      const { url } = await storage.presignDownload(key, {
        audience: 'client',
        filename: 'Minha Aula – edição "final".mp4',
      });
      const response = await fetch(url);

      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
      expect(response.headers.get('content-disposition')).toBe(
        'attachment; filename="Minha Aula _ edi__o _final_.mp4"; ' +
          "filename*=UTF-8''Minha%20Aula%20%E2%80%93%20edi%C3%A7%C3%A3o%20%22final%22.mp4",
      );
    });

    it('should serve the object inline when no file name is given', async () => {
      const key = nextKey();
      await storeObject(key, patternedBytes(64));

      const { url } = await storage.presignDownload(key, {
        audience: 'internal',
      });
      const response = await fetch(url);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBeNull();
    });

    it('should refuse the URL once its signature is tampered with', async () => {
      const key = nextKey();
      await storeObject(key, patternedBytes(64));

      const { url } = await storage.presignDownload(key, {
        audience: 'client',
      });
      const tampered = new URL(url);
      tampered.searchParams.set('X-Amz-Expires', '604800');

      expect((await fetch(tampered)).status).toBe(403);
    });
  });

  describe('signing client by audience', () => {
    const splitConfig = createTestStorageConfig({
      publicEndpoint: 'http://storage.public.test:9000',
    });
    let splitModule: TestingModule;
    let splitStorage: StorageService;

    beforeAll(async () => {
      // Only signs URLs, so it never needs to reach the public address.
      splitModule = await createStorageModule(splitConfig);
      splitStorage = splitModule.get(StorageService);
    });

    afterAll(async () => {
      await splitModule?.close();
    });

    it('should sign client URLs for the public endpoint and internal URLs for the internal one', async () => {
      const key = nextKey();
      const publicHost = new URL(splitConfig.publicEndpoint).host;
      const internalHost = new URL(splitConfig.endpoint).host;
      expect(publicHost).not.toBe(internalHost);

      const uploadPart = await splitStorage.presignUploadPart(key, 'id', 1);
      const clientDownload = await splitStorage.presignDownload(key, {
        audience: 'client',
      });
      const internalDownload = await splitStorage.presignDownload(key, {
        audience: 'internal',
      });

      expect(new URL(uploadPart.url).host).toBe(publicHost);
      expect(new URL(clientDownload.url).host).toBe(publicHost);
      expect(new URL(internalDownload.url).host).toBe(internalHost);
    });

    it('should report the instant each kind of URL expires', async () => {
      const key = nextKey();
      const before = Date.now();

      const uploadPart = await splitStorage.presignUploadPart(key, 'id', 1);
      const download = await splitStorage.presignDownload(key, {
        audience: 'client',
      });

      const uploadTtl = uploadPart.expiresAt.getTime() - before;
      const downloadTtl = download.expiresAt.getTime() - before;
      expect(uploadTtl).toBeLessThanOrEqual(
        splitConfig.uploadUrlExpiresSeconds * 1000,
      );
      expect(uploadTtl).toBeGreaterThan(
        (splitConfig.uploadUrlExpiresSeconds - 5) * 1000,
      );
      expect(downloadTtl).toBeLessThanOrEqual(
        splitConfig.downloadUrlExpiresSeconds * 1000,
      );
      expect(downloadTtl).toBeGreaterThan(
        (splitConfig.downloadUrlExpiresSeconds - 5) * 1000,
      );
      expect(new URL(uploadPart.url).searchParams.get('X-Amz-Expires')).toBe(
        String(splitConfig.uploadUrlExpiresSeconds),
      );
      expect(new URL(download.url).searchParams.get('X-Amz-Expires')).toBe(
        String(splitConfig.downloadUrlExpiresSeconds),
      );
    });
  });

  describe('thumbnails and object removal', () => {
    it('should store a thumbnail that anyone can read at its public URL', async () => {
      const key = thumbnailObjectKey('video-thumbnail');
      const image = patternedBytes(512);

      await storage.putThumbnail(key, image);
      const response = await fetch(storage.thumbnailPublicUrl(key));

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
    });

    it('should delete objects from either bucket', async () => {
      const videoKey = nextKey();
      const thumbnailKey = thumbnailObjectKey('video-to-delete');
      await storeObject(videoKey, patternedBytes(64));
      await storage.putThumbnail(thumbnailKey, patternedBytes(64));

      await storage.deleteObject('videos', videoKey);
      await storage.deleteObject('thumbnails', thumbnailKey);

      expect(await storage.objectExists(videoKey)).toBe(false);
      expect(
        (await fetch(storage.thumbnailPublicUrl(thumbnailKey))).status,
      ).toBe(404);
    });
  });
});
