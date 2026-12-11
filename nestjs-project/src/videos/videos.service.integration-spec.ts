import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, QueryFailedError, type Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import {
  UploadNotInProgressException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { originalObjectKey } from '../storage/storage.constants';
import { StorageUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  createTestQueueConfig,
  createTestQueueRootModule,
  emptyTestQueue,
} from '../test/queue';
import { createTestStorageConfig, removeTestBuckets } from '../test/storage';
import { User } from '../users/entities/user.entity';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './processing/video-processing.constants';
import * as publicIdUtil from './public-id.util';
import { MAX_PUBLIC_ID_ATTEMPTS } from './videos.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('VideosService (integration)', () => {
  const storageTestConfig = createTestStorageConfig();
  let module: TestingModule;
  let dataSource: DataSource;
  let videosService: VideosService;
  let storageService: StorageService;
  let videoRepository: Repository<Video>;
  let queue: Queue<ProcessVideoJobData>;
  let counter = 0;

  beforeAll(async () => {
    await removeTestBuckets(storageTestConfig);

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videosConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        createTestQueueRootModule(),
        VideosModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();
    // init() runs the bootstrap that creates the test buckets.
    await module.init();

    dataSource = module.get(DataSource);
    videosService = module.get(VideosService);
    storageService = module.get(StorageService);
    videoRepository = dataSource.getRepository(Video);
    queue = module.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
      { strict: false },
    );
  });

  afterAll(async () => {
    if (queue) {
      await emptyTestQueue(queue);
    }
    await module?.close();
    await removeTestBuckets(storageTestConfig);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyTestQueue(queue);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function createUserWithChannel(): Promise<{
    user: User;
    channel: Channel;
  }> {
    const suffix = ++counter;
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: `videos_svc_${suffix}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: `Channel ${suffix}`,
        nickname: `videos_svc_${suffix}`,
        user_id: user.id,
      }),
    );
    return { user, channel };
  }

  function makeDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
    return {
      filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      size_bytes: 150_000_000,
      ...overrides,
    };
  }

  describe('create', () => {
    it('should persist the draft in the channel of the user', async () => {
      const { user, channel } = await createUserWithChannel();
      await createUserWithChannel();

      const result = await videosService.create(user.id, makeDto());

      const row = await videoRepository.findOneByOrFail({
        public_id: result.public_id,
      });
      expect(row.channel_id).toBe(channel.id);
      expect(row.status).toBe(VideoStatus.DRAFT);
      expect(row.title).toBe('Minha Aula');
      expect(row.original_filename).toBe('Minha Aula.mp4');
      expect(row.content_type).toBe('video/mp4');
      expect(row.declared_size_bytes).toBe(150_000_000);
      expect(row.size_bytes).toBeNull();
      expect(row.upload_id).toEqual(expect.any(String));
      expect(await videoRepository.count()).toBe(1);
    });

    it('should return what the database stored, with the declared size and no metadata', async () => {
      const { user } = await createUserWithChannel();

      const result = await videosService.create(user.id, makeDto());

      const row = await videoRepository.findOneByOrFail({
        public_id: result.public_id,
      });
      expect(result.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(result.size_bytes).toBe(150_000_000);
      expect(result.duration_seconds).toBeNull();
      expect(result.thumbnail_url).toBeNull();
      expect(result.failure_reason).toBeNull();
      expect(result.created_at).toEqual(row.created_at);
      expect(result.updated_at).toEqual(row.updated_at);
      expect(result).not.toHaveProperty('id');
      expect(result).not.toHaveProperty('channel_id');
      expect(result).not.toHaveProperty('upload_id');
    });

    it('should start a multipart upload without parts under the key of the video', async () => {
      const { user } = await createUserWithChannel();

      const result = await videosService.create(user.id, makeDto());

      const row = await videoRepository.findOneByOrFail({
        public_id: result.public_id,
      });
      const parts = await storageService.listParts(
        originalObjectKey(row.id),
        row.upload_id!,
      );
      expect(parts).toEqual([]);
    });

    it('should keep the declared size of a 10 GiB file exact', async () => {
      const { user } = await createUserWithChannel();
      const tenGib = 10 * 1024 ** 3;

      const result = await videosService.create(
        user.id,
        makeDto({ size_bytes: tenGib }),
      );

      const row = await videoRepository.findOneByOrFail({
        public_id: result.public_id,
      });
      expect(row.declared_size_bytes).toBe(tenGib);
      expect(result.size_bytes).toBe(tenGib);
      expect(result.upload.part_count).toBe(160);
    });

    it('should give a different public id to each video of the same user', async () => {
      const { user } = await createUserWithChannel();

      const first = await videosService.create(user.id, makeDto());
      const second = await videosService.create(user.id, makeDto());

      expect(second.public_id).not.toBe(first.public_id);
      expect(await videoRepository.count()).toBe(2);
    });

    it('should recover from a public id that is already taken', async () => {
      const { user } = await createUserWithChannel();
      const first = await videosService.create(user.id, makeDto());
      const generate = jest
        .spyOn(publicIdUtil, 'generatePublicId')
        .mockReturnValueOnce(first.public_id)
        .mockReturnValueOnce(first.public_id);

      const second = await videosService.create(
        user.id,
        makeDto({ filename: 'Outra.webm', content_type: 'video/webm' }),
      );

      // Two colliding tries, then one with a free id.
      expect(generate).toHaveBeenCalledTimes(3);
      expect(second.public_id).not.toBe(first.public_id);
      const row = await videoRepository.findOneByOrFail({
        public_id: second.public_id,
      });
      expect(row.title).toBe('Outra');
      expect(
        await storageService.listParts(
          originalObjectKey(row.id),
          row.upload_id!,
        ),
      ).toEqual([]);
      expect(await videoRepository.count()).toBe(2);
    });

    it('should abort the upload and keep no draft when no free public id is found', async () => {
      const { user } = await createUserWithChannel();
      const first = await videosService.create(user.id, makeDto());
      const generate = jest
        .spyOn(publicIdUtil, 'generatePublicId')
        .mockReturnValue(first.public_id);
      const createUpload = jest.spyOn(storageService, 'createMultipartUpload');

      await expect(
        videosService.create(user.id, makeDto()),
      ).rejects.toBeInstanceOf(QueryFailedError);

      expect(generate).toHaveBeenCalledTimes(MAX_PUBLIC_ID_ATTEMPTS);
      expect(await videoRepository.count()).toBe(1);
      const [key] = createUpload.mock.calls[0];
      const uploadId = (await createUpload.mock.results[0].value) as string;
      // The upload the failed attempt started no longer exists in storage.
      await expect(
        storageService.listParts(key, uploadId),
      ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
    });
  });

  describe('findOwnedByPublicId', () => {
    it('should return the video to the owner of its channel', async () => {
      const { user, channel } = await createUserWithChannel();
      const created = await videosService.create(user.id, makeDto());
      const other = await videosService.create(
        user.id,
        makeDto({ filename: 'Outra.webm', content_type: 'video/webm' }),
      );

      const video = await videosService.findOwnedByPublicId(
        user.id,
        created.public_id,
      );

      expect(video).toBeInstanceOf(Video);
      expect(video.public_id).toBe(created.public_id);
      expect(video.public_id).not.toBe(other.public_id);
      expect(video.channel_id).toBe(channel.id);
      expect(video.title).toBe('Minha Aula');
      expect(video.declared_size_bytes).toBe(150_000_000);
      expect(video.upload_id).toEqual(expect.any(String));
    });

    it('should report the video of another user as not found', async () => {
      const owner = await createUserWithChannel();
      const stranger = await createUserWithChannel();
      const created = await videosService.create(owner.user.id, makeDto());

      await expect(
        videosService.findOwnedByPublicId(stranger.user.id, created.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should report a public id that does not exist as not found', async () => {
      const { user } = await createUserWithChannel();
      await videosService.create(user.id, makeDto());

      await expect(
        videosService.findOwnedByPublicId(user.id, 'naoExiste00'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should report a user without a channel as not found', async () => {
      const owner = await createUserWithChannel();
      const created = await videosService.create(owner.user.id, makeDto());
      const userWithoutChannel = await dataSource.getRepository(User).save(
        dataSource.getRepository(User).create({
          email: 'videos_svc_no_channel@example.com',
          password: 'hashed',
        }),
      );

      await expect(
        videosService.findOwnedByPublicId(
          userWithoutChannel.id,
          created.public_id,
        ),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('signUploadParts and listUploadedParts', () => {
    it('should sign a URL that accepts the part, and then list the part sent', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(
        user.id,
        makeDto({ size_bytes: 1024 }),
      );
      const bytes = Buffer.alloc(1024, 7);
      const before = Date.now();

      const signed = await videosService.signUploadParts(
        user.id,
        created.public_id,
        [1],
      );

      expect(signed.parts).toHaveLength(1);
      expect(signed.parts[0].part_number).toBe(1);
      expect(signed.expires_at.getTime()).toBeGreaterThan(before);
      expect(signed.expires_at.getTime()).toBeLessThanOrEqual(
        Date.now() + storageTestConfig.uploadUrlExpiresSeconds * 1000,
      );

      const sent = await fetch(signed.parts[0].url, {
        method: 'PUT',
        body: bytes,
      });

      expect(sent.status).toBe(200);
      const etag = sent.headers.get('etag');
      expect(etag).toBeTruthy();

      const listed = await videosService.listUploadedParts(
        user.id,
        created.public_id,
      );

      expect(listed).toEqual({
        part_size_bytes: 64 * 1024 ** 2,
        part_count: 1,
        parts: [{ part_number: 1, size_bytes: 1024, etag }],
      });
    });

    it('should list no parts for a draft that received none', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(user.id, makeDto());

      const listed = await videosService.listUploadedParts(
        user.id,
        created.public_id,
      );

      expect(listed).toEqual({
        part_size_bytes: 64 * 1024 ** 2,
        part_count: 3,
        parts: [],
      });
    });

    it('should refuse both operations once the video left the draft status', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(user.id, makeDto());
      await videoRepository.update(
        { public_id: created.public_id },
        { status: VideoStatus.PROCESSING },
      );

      await expect(
        videosService.signUploadParts(user.id, created.public_id, [1]),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);
      await expect(
        videosService.listUploadedParts(user.id, created.public_id),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);
    });

    it('should report the upload as not in progress when the storage already discarded it, keeping the draft', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(user.id, makeDto());
      const draft = await videoRepository.findOneByOrFail({
        public_id: created.public_id,
      });
      // What the storage does by itself to an upload left unfinished.
      await storageService.abortMultipartUpload(
        originalObjectKey(draft.id),
        draft.upload_id!,
      );

      await expect(
        videosService.listUploadedParts(user.id, created.public_id),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);

      const unchanged = await videoRepository.findOneByOrFail({
        public_id: created.public_id,
      });
      expect(unchanged.status).toBe(VideoStatus.DRAFT);
      expect(unchanged.upload_id).toBe(draft.upload_id);
    });
  });

  describe('completeUpload', () => {
    /** A draft of one part of 1024 bytes, already sent to the storage. */
    async function createDraftWithPartSent(): Promise<{
      user: User;
      publicId: string;
      etag: string;
    }> {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(
        user.id,
        makeDto({ size_bytes: 1024 }),
      );
      const signed = await videosService.signUploadParts(
        user.id,
        created.public_id,
        [1],
      );
      const sent = await fetch(signed.parts[0].url, {
        method: 'PUT',
        body: Buffer.alloc(1024, 7),
      });
      expect(sent.status).toBe(200);
      return {
        user,
        publicId: created.public_id,
        etag: sent.headers.get('etag')!,
      };
    }

    it('should assemble the object, save its size and move the video to processing', async () => {
      const { user, publicId, etag } = await createDraftWithPartSent();

      const result = await videosService.completeUpload(user.id, publicId, [
        { part_number: 1, etag },
      ]);

      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(result.size_bytes).toBe(1024);
      const row = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      expect(row.status).toBe(VideoStatus.PROCESSING);
      expect(row.size_bytes).toBe(1024);
      expect(row.upload_id).toBeNull();
      expect(
        await storageService.getObjectSize(originalObjectKey(row.id)),
      ).toBe(1024);
    });

    it('should publish the processing job under the id of the video', async () => {
      const { user, publicId, etag } = await createDraftWithPartSent();

      await videosService.completeUpload(user.id, publicId, [
        { part_number: 1, etag },
      ]);

      const row = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      const job = await queue.getJob(row.id);
      expect(job).toBeDefined();
      expect(job!.name).toBe(PROCESS_VIDEO_JOB);
      expect(job!.data).toEqual({ videoId: row.id });
      expect(await queue.getJobs()).toHaveLength(1);
    });

    it('should return the current state and keep a single job when the call is repeated', async () => {
      const { user, publicId, etag } = await createDraftWithPartSent();
      const parts = [{ part_number: 1, etag }];

      const first = await videosService.completeUpload(
        user.id,
        publicId,
        parts,
      );
      const second = await videosService.completeUpload(
        user.id,
        publicId,
        parts,
      );

      expect(second).toEqual(first);
      expect(await queue.getJobs()).toHaveLength(1);
    });

    it('should publish the job again when a video in processing lost it', async () => {
      const { user, publicId, etag } = await createDraftWithPartSent();
      const parts = [{ part_number: 1, etag }];
      await videosService.completeUpload(user.id, publicId, parts);
      await emptyTestQueue(queue);

      await videosService.completeUpload(user.id, publicId, parts);

      const row = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      expect(await queue.getJob(row.id)).toBeDefined();
    });

    it('should recover a draft whose object was assembled but whose status was never saved', async () => {
      const { user, publicId, etag } = await createDraftWithPartSent();
      const draft = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      // What an API that stopped right after the storage call leaves behind.
      await storageService.completeMultipartUpload(
        originalObjectKey(draft.id),
        draft.upload_id!,
        [{ partNumber: 1, etag }],
      );

      const result = await videosService.completeUpload(user.id, publicId, [
        { part_number: 1, etag },
      ]);

      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(result.size_bytes).toBe(1024);
      expect(await queue.getJob(draft.id)).toBeDefined();
    });
  });

  describe('abortUpload', () => {
    it('should discard the parts already sent and delete the draft', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(
        user.id,
        makeDto({ size_bytes: 1024 }),
      );
      const signed = await videosService.signUploadParts(
        user.id,
        created.public_id,
        [1],
      );
      const sent = await fetch(signed.parts[0].url, {
        method: 'PUT',
        body: Buffer.alloc(1024, 7),
      });
      expect(sent.status).toBe(200);
      const draft = await videoRepository.findOneByOrFail({
        public_id: created.public_id,
      });
      const key = originalObjectKey(draft.id);

      await videosService.abortUpload(user.id, created.public_id);

      expect(
        await videoRepository.findOneBy({ public_id: created.public_id }),
      ).toBeNull();
      await expect(
        storageService.listParts(key, draft.upload_id!),
      ).rejects.toBeInstanceOf(StorageUploadNotFoundError);
      expect(await storageService.objectExists(key)).toBe(false);
    });

    it('should delete the draft even when its upload was already aborted in storage', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(user.id, makeDto());
      const draft = await videoRepository.findOneByOrFail({
        public_id: created.public_id,
      });
      await storageService.abortMultipartUpload(
        originalObjectKey(draft.id),
        draft.upload_id!,
      );

      await videosService.abortUpload(user.id, created.public_id);

      expect(await videoRepository.count()).toBe(0);
    });

    it('should leave the other videos of the user untouched', async () => {
      const { user } = await createUserWithChannel();
      const cancelled = await videosService.create(user.id, makeDto());
      const kept = await videosService.create(user.id, makeDto());

      await videosService.abortUpload(user.id, cancelled.public_id);

      const remaining = await videoRepository.find();
      expect(remaining.map((video) => video.public_id)).toEqual([
        kept.public_id,
      ]);
      expect(
        await storageService.listParts(
          originalObjectKey(remaining[0].id),
          remaining[0].upload_id!,
        ),
      ).toEqual([]);
    });

    it('should refuse a video that already left the draft status and keep it', async () => {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(user.id, makeDto());
      await videoRepository.update(
        { public_id: created.public_id },
        { status: VideoStatus.READY },
      );

      await expect(
        videosService.abortUpload(user.id, created.public_id),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);

      expect(await videoRepository.count()).toBe(1);
    });
  });

  describe('getPlaybackUrl and getDownloadUrl', () => {
    // 1024 bytes that differ from one another, to tell ranges apart.
    const CONTENT = Buffer.alloc(1024);
    CONTENT.forEach((_, index) => {
      CONTENT[index] = index % 251;
    });

    /** A video in `ready` whose original holds `CONTENT`. */
    async function createReadyVideo(
      filename = 'Minha Aula.mp4',
    ): Promise<{ user: User; publicId: string }> {
      const { user } = await createUserWithChannel();
      const created = await videosService.create(
        user.id,
        makeDto({ filename, size_bytes: CONTENT.length }),
      );
      const signed = await videosService.signUploadParts(
        user.id,
        created.public_id,
        [1],
      );
      const sent = await fetch(signed.parts[0].url, {
        method: 'PUT',
        body: CONTENT,
      });
      expect(sent.status).toBe(200);
      await videosService.completeUpload(user.id, created.public_id, [
        { part_number: 1, etag: sent.headers.get('etag')! },
      ]);
      await videoRepository.update(
        { public_id: created.public_id },
        { status: VideoStatus.READY },
      );
      return { user, publicId: created.public_id };
    }

    it('should sign a playback URL the storage answers to a Range request with 206', async () => {
      const { user, publicId } = await createReadyVideo();

      const { url } = await videosService.getPlaybackUrl(user.id, publicId);

      const response = await fetch(url, {
        headers: { Range: 'bytes=100-199' },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe(
        `bytes 100-199/${CONTENT.length}`,
      );
      expect(response.headers.get('content-type')).toBe('video/mp4');
      const body = Buffer.from(await response.arrayBuffer());
      expect(body.equals(CONTENT.subarray(100, 200))).toBe(true);
    });

    it('should sign a playback URL that serves the whole file inline', async () => {
      const { user, publicId } = await createReadyVideo();

      const { url } = await videosService.getPlaybackUrl(user.id, publicId);

      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBeNull();
      const body = Buffer.from(await response.arrayBuffer());
      expect(body.equals(CONTENT)).toBe(true);
    });

    it('should sign a download URL served as an attachment with the original file name', async () => {
      const { user, publicId } = await createReadyVideo('Aula de Violão.mp4');

      const { url } = await videosService.getDownloadUrl(user.id, publicId);

      const response = await fetch(url);
      expect(response.status).toBe(200);
      const disposition = response.headers.get('content-disposition');
      expect(disposition).toContain('attachment');
      expect(disposition).toContain('filename="Aula de Viol_o.mp4"');
      expect(disposition).toContain(
        `filename*=UTF-8''${encodeURIComponent('Aula de Violão.mp4')}`,
      );
      const body = Buffer.from(await response.arrayBuffer());
      expect(body.equals(CONTENT)).toBe(true);
    });

    it('should report the instant the URLs expire, after the configured validity', async () => {
      const { user, publicId } = await createReadyVideo();
      const before = Date.now();

      const playback = await videosService.getPlaybackUrl(user.id, publicId);
      const download = await videosService.getDownloadUrl(user.id, publicId);

      const validityMs = storageTestConfig.downloadUrlExpiresSeconds * 1000;
      for (const { expires_at: expiresAt } of [playback, download]) {
        // The signing date is truncated to the second.
        expect(expiresAt.getTime()).toBeGreaterThan(before + validityMs - 1000);
        expect(expiresAt.getTime()).toBeLessThanOrEqual(
          Date.now() + validityMs,
        );
      }
    });

    it('should sign URLs the storage refuses with 403 once they expire', async () => {
      const { user, publicId } = await createReadyVideo();
      const configuredValidity = storageTestConfig.downloadUrlExpiresSeconds;
      // The storage service reads the validity from this object at each call.
      storageTestConfig.downloadUrlExpiresSeconds = 1;
      let playback: { url: string; expires_at: Date };
      let download: { url: string; expires_at: Date };
      try {
        playback = await videosService.getPlaybackUrl(user.id, publicId);
        download = await videosService.getDownloadUrl(user.id, publicId);
      } finally {
        storageTestConfig.downloadUrlExpiresSeconds = configuredValidity;
      }
      expect((await fetch(playback.url)).status).toBe(200);

      const lastExpiry = Math.max(
        playback.expires_at.getTime(),
        download.expires_at.getTime(),
      );
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, lastExpiry - Date.now()) + 1500),
      );

      expect((await fetch(playback.url)).status).toBe(403);
      expect((await fetch(download.url)).status).toBe(403);
    }, 15_000);

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
      'should refuse both URLs for a video in status %s',
      async (status) => {
        const { user, publicId } = await createReadyVideo();
        await videoRepository.update({ public_id: publicId }, { status });

        await expect(
          videosService.getPlaybackUrl(user.id, publicId),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
        await expect(
          videosService.getDownloadUrl(user.id, publicId),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
      },
    );

    it('should report the video of another user as not found', async () => {
      const { publicId } = await createReadyVideo();
      const { user: other } = await createUserWithChannel();

      await expect(
        videosService.getPlaybackUrl(other.id, publicId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        videosService.getDownloadUrl(other.id, publicId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
});
