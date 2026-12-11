import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, type Repository } from 'typeorm';
import storageConfig from '../../config/storage.config';
import { InvalidMediaError } from '../../media/media.errors';
import { MediaModule } from '../../media/media.module';
import { ProcessFailedError } from '../../media/process-runner';
import { thumbnailObjectKey } from '../../storage/storage.constants';
import { StorageModule } from '../../storage/storage.module';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import {
  createTestMediaDir,
  generateTestAudio,
  generateTestVideo,
  removeTestMediaDir,
  writeTestTextFile,
} from '../../test/media';
import {
  createTestS3Client,
  createTestStorageConfig,
  removeTestBuckets,
} from '../../test/storage';
import {
  createTestVideo,
  storeTestOriginal,
  VIDEO_PROCESSING_TEST_ENTITIES,
} from '../../test/video-processing';
import { Video, VideoStatus } from '../entities/video.entity';
import { VIDEO_FAILURE_REASONS } from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';

const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);

describe('VideoProcessingService (integration)', () => {
  const storageTestConfig = createTestStorageConfig();
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideoProcessingService;
  let storageService: StorageService;
  let videoRepository: Repository<Video>;
  let s3: S3Client;
  let mediaDir: string;
  let videoWithAudio: string;
  let videoWithoutAudio: string;
  let audioOnly: string;
  let textFile: string;

  beforeAll(async () => {
    await removeTestBuckets(storageTestConfig);
    mediaDir = await createTestMediaDir();
    videoWithAudio = await generateTestVideo(mediaDir, {
      name: 'with-audio.mp4',
    });
    videoWithoutAudio = await generateTestVideo(mediaDir, {
      name: 'without-audio.mp4',
      withAudio: false,
    });
    audioOnly = await generateTestAudio(mediaDir);
    textFile = await writeTestTextFile(mediaDir);

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(
          createTestDataSource(VIDEO_PROCESSING_TEST_ENTITIES).options,
        ),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
        MediaModule,
      ],
      providers: [VideoProcessingService],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig)
      .compile();
    module.useLogger(false);
    // init() runs the bootstrap that creates the test buckets.
    await module.init();

    dataSource = module.get(DataSource);
    service = module.get(VideoProcessingService);
    storageService = module.get(StorageService);
    videoRepository = dataSource.getRepository(Video);
    s3 = createTestS3Client(storageTestConfig);
  }, 60_000);

  afterAll(async () => {
    s3?.destroy();
    await module?.close();
    await removeTestBuckets(storageTestConfig);
    await removeTestMediaDir(mediaDir);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function createVideoWithOriginal(
    filePath: string,
    overrides: Partial<Video> = {},
  ): Promise<Video> {
    const video = await createTestVideo(dataSource, overrides);
    await storeTestOriginal(s3, storageTestConfig, video.id, filePath);
    return video;
  }

  const reload = (video: Video) =>
    videoRepository.findOneByOrFail({ id: video.id });

  describe('process — valid video', () => {
    it('should store the metadata and move the video to ready', async () => {
      const video = await createVideoWithOriginal(videoWithAudio);

      await service.process(video.id);

      const processed = await reload(video);
      expect(processed.status).toBe(VideoStatus.READY);
      expect(processed.failure_reason).toBeNull();
      expect(processed.duration_seconds).toBeGreaterThan(1.9);
      expect(processed.duration_seconds).toBeLessThan(2.2);
      expect(processed.width).toBe(320);
      expect(processed.height).toBe(240);
      expect(processed.video_codec).toBe('h264');
      expect(processed.audio_codec).toBe('aac');
      expect(processed.container_format).toContain('mp4');
      expect(processed.bitrate).toBeGreaterThan(0);
      expect(processed.frame_rate).toBe(25);
      expect(processed.thumbnail_key).toBe(thumbnailObjectKey(video.id));
    });

    it('should store a JPEG thumbnail anyone can read without credentials', async () => {
      const video = await createVideoWithOriginal(videoWithAudio);

      await service.process(video.id);

      const { thumbnail_key: thumbnailKey } = await reload(video);
      const response = await fetch(
        storageService.thumbnailPublicUrl(thumbnailKey!),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      const image = Buffer.from(await response.arrayBuffer());
      expect(image.subarray(0, 3)).toEqual(JPEG_START);
      expect(image.length).toBeGreaterThan(1000);
    });

    it('should leave the audio codec null for a video without an audio track', async () => {
      const video = await createVideoWithOriginal(videoWithoutAudio);

      await service.process(video.id);

      const processed = await reload(video);
      expect(processed.status).toBe(VideoStatus.READY);
      expect(processed.audio_codec).toBeNull();
      expect(processed.video_codec).toBe('h264');
      expect(processed.width).toBe(320);
      expect(processed.thumbnail_key).toBe(thumbnailObjectKey(video.id));
    });

    it('should clear the failure reason and not touch the other videos', async () => {
      const other = await createVideoWithOriginal(videoWithAudio);
      const video = await createVideoWithOriginal(videoWithAudio);

      await service.process(video.id);

      expect((await reload(video)).status).toBe(VideoStatus.READY);
      const untouched = await reload(other);
      expect(untouched.status).toBe(VideoStatus.PROCESSING);
      expect(untouched.thumbnail_key).toBeNull();
      expect(untouched.duration_seconds).toBeNull();
    });
  });

  describe('process — file that is not a video', () => {
    it('should fail with InvalidMediaError for a text file and leave the video in processing', async () => {
      const video = await createVideoWithOriginal(textFile);

      await expect(service.process(video.id)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );

      const unchanged = await reload(video);
      expect(unchanged.status).toBe(VideoStatus.PROCESSING);
      expect(unchanged.thumbnail_key).toBeNull();
    });

    it('should fail with InvalidMediaError for a file with audio only', async () => {
      const video = await createVideoWithOriginal(audioOnly);

      await expect(service.process(video.id)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );

      expect((await reload(video)).status).toBe(VideoStatus.PROCESSING);
    });

    it('should fail with an error that is not InvalidMediaError when the original is missing in storage', async () => {
      const video = await createTestVideo(dataSource);

      const failure = service.process(video.id);

      await expect(failure).rejects.toBeInstanceOf(ProcessFailedError);
      await expect(failure).rejects.not.toBeInstanceOf(InvalidMediaError);
      expect((await reload(video)).status).toBe(VideoStatus.PROCESSING);
    });
  });

  describe('process — video outside processing', () => {
    it.each([VideoStatus.READY, VideoStatus.DRAFT, VideoStatus.ERROR])(
      'should do nothing for a video in status %s',
      async (status) => {
        const video = await createVideoWithOriginal(videoWithAudio, {
          status,
        });
        const presign = jest.spyOn(storageService, 'presignDownload');
        const putThumbnail = jest.spyOn(storageService, 'putThumbnail');

        await expect(service.process(video.id)).resolves.toBeUndefined();

        const unchanged = await reload(video);
        expect(unchanged.status).toBe(status);
        expect(unchanged.thumbnail_key).toBeNull();
        expect(unchanged.duration_seconds).toBeNull();
        expect(unchanged.updated_at).toEqual(video.updated_at);
        expect(presign).not.toHaveBeenCalled();
        expect(putThumbnail).not.toHaveBeenCalled();
      },
    );

    it('should do nothing for a video that does not exist', async () => {
      const putThumbnail = jest.spyOn(storageService, 'putThumbnail');

      await expect(service.process(randomUUID())).resolves.toBeUndefined();

      expect(putThumbnail).not.toHaveBeenCalled();
    });

    it('should not overwrite the status of a video that left processing during the run', async () => {
      const video = await createVideoWithOriginal(videoWithAudio);
      // While the thumbnail is being stored, something else fails the video.
      jest
        .spyOn(storageService, 'putThumbnail')
        .mockImplementation(async () => {
          await videoRepository.update(
            { id: video.id },
            {
              status: VideoStatus.ERROR,
              failure_reason: VIDEO_FAILURE_REASONS.PROCESSING_FAILED,
            },
          );
        });

      await service.process(video.id);

      const unchanged = await reload(video);
      expect(unchanged.status).toBe(VideoStatus.ERROR);
      expect(unchanged.failure_reason).toBe('PROCESSING_FAILED');
      expect(unchanged.duration_seconds).toBeNull();
    });
  });

  describe('markFailed', () => {
    it.each([
      VIDEO_FAILURE_REASONS.INVALID_MEDIA,
      VIDEO_FAILURE_REASONS.PROCESSING_FAILED,
    ])(
      'should move a video in processing to error with the reason %s',
      async (reason) => {
        const video = await createTestVideo(dataSource);

        await service.markFailed(video.id, reason);

        const failed = await reload(video);
        expect(failed.status).toBe(VideoStatus.ERROR);
        expect(failed.failure_reason).toBe(reason);
      },
    );

    it('should not change a video that is already ready', async () => {
      const video = await createTestVideo(dataSource, {
        status: VideoStatus.READY,
      });

      await service.markFailed(
        video.id,
        VIDEO_FAILURE_REASONS.PROCESSING_FAILED,
      );

      const unchanged = await reload(video);
      expect(unchanged.status).toBe(VideoStatus.READY);
      expect(unchanged.failure_reason).toBeNull();
    });
  });
});
