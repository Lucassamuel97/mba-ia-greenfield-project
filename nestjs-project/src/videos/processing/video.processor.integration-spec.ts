import type { S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Job, Queue } from 'bullmq';
import { DataSource, type Repository } from 'typeorm';
import queueConfig from '../../config/queue.config';
import storageConfig from '../../config/storage.config';
import { thumbnailObjectKey } from '../../storage/storage.constants';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import {
  createTestMediaDir,
  generateTestVideo,
  removeTestMediaDir,
  writeTestTextFile,
} from '../../test/media';
import {
  createTestQueueConfig,
  createTestQueueRootModule,
  emptyTestQueue,
} from '../../test/queue';
import {
  createTestS3Client,
  createTestStorageConfig,
  removeTestBuckets,
} from '../../test/storage';
import {
  createTestVideo,
  storeTestOriginal,
  VIDEO_PROCESSING_TEST_ENTITIES,
  waitFor,
} from '../../test/video-processing';
import { Video, VideoStatus } from '../entities/video.entity';
import { VideoProcessingWorkerModule } from './video-processing-worker.module';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

// The job options of the application, with a wait between tries short enough
// for a test: 100 ms and 200 ms instead of 5 s and 10 s.
const TEST_JOB_OPTIONS = {
  ...PROCESS_VIDEO_JOB_OPTIONS,
  backoff: { type: 'exponential', delay: 100 },
};

// An address where nothing listens: reading from it fails the way an
// unavailable storage server does.
const UNREACHABLE_URL = {
  url: 'http://127.0.0.1:1/unavailable/original',
  expiresAt: new Date(Date.now() + 60_000),
};

describe('VideoProcessor (integration)', () => {
  const storageTestConfig = createTestStorageConfig();
  let module: TestingModule;
  let dataSource: DataSource;
  let queue: Queue<ProcessVideoJobData>;
  let processor: VideoProcessor;
  let processingService: VideoProcessingService;
  let storageService: StorageService;
  let videoRepository: Repository<Video>;
  let s3: S3Client;
  let mediaDir: string;
  let validVideo: string;
  let textFile: string;

  beforeAll(async () => {
    await removeTestBuckets(storageTestConfig);
    mediaDir = await createTestMediaDir();
    validVideo = await generateTestVideo(mediaDir);
    textFile = await writeTestTextFile(mediaDir);

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(VIDEO_PROCESSING_TEST_ENTITIES).options,
        ),
        createTestQueueRootModule(),
        VideoProcessingWorkerModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();
    module.useLogger(false);

    queue = module.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
      { strict: false },
    );
    // Drop what an interrupted run left before the worker starts consuming.
    await emptyTestQueue(queue);
    // init() creates the test buckets and starts the worker.
    await module.init();

    dataSource = module.get(DataSource);
    processor = module.get(VideoProcessor);
    processingService = module.get(VideoProcessingService);
    storageService = module.get(StorageService, { strict: false });
    videoRepository = dataSource.getRepository(Video);
    s3 = createTestS3Client(storageTestConfig);
  }, 60_000);

  afterAll(async () => {
    s3?.destroy();
    // Closing the module closes the worker before the queue is emptied.
    await module?.close();
    await removeTestBuckets(storageTestConfig);
    await removeTestMediaDir(mediaDir);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyTestQueue(queue);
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

  const enqueue = (videoId: string) =>
    queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      { ...TEST_JOB_OPTIONS, jobId: videoId },
    );

  const waitForStatus = (video: Video, status: VideoStatus) =>
    waitFor(
      () => videoRepository.findOneByOrFail({ id: video.id }),
      (current) => current.status === status,
    );

  /** Resolves when the worker reports the job of this video as completed. */
  function completionOf(videoId: string): Promise<void> {
    return new Promise((resolve) => {
      const onCompleted = (job: Job) => {
        if (job.id === videoId) {
          processor.worker.off('completed', onCompleted);
          resolve();
        }
      };
      processor.worker.on('completed', onCompleted);
    });
  }

  it('should consume the queue with a single worker', async () => {
    const workers = await waitFor(
      () => queue.getWorkers(),
      (found) => found.length > 0,
    );

    expect(workers).toHaveLength(1);
    expect(processor.worker.name).toBe(VIDEO_PROCESSING_QUEUE);
  });

  it('should take a job to ready, with metadata and thumbnail, and remove it from the queue', async () => {
    const video = await createVideoWithOriginal(validVideo);
    const completed = completionOf(video.id);

    await enqueue(video.id);

    await completed;
    const processed = await videoRepository.findOneByOrFail({ id: video.id });
    expect(processed.status).toBe(VideoStatus.READY);
    expect(processed.failure_reason).toBeNull();
    expect(processed.width).toBe(320);
    expect(processed.height).toBe(240);
    expect(processed.video_codec).toBe('h264');
    expect(processed.audio_codec).toBe('aac');
    expect(processed.duration_seconds).toBeGreaterThan(1.9);
    expect(processed.thumbnail_key).toBe(thumbnailObjectKey(video.id));
    const thumbnail = await fetch(
      storageService.thumbnailPublicUrl(processed.thumbnail_key!),
    );
    expect(thumbnail.status).toBe(200);
    await waitFor(
      () => queue.getJob(video.id),
      (job) => job === undefined,
    );
  }, 30_000);

  it('should fail a file that is not a video on the first try, without retrying, and keep the failed job', async () => {
    const video = await createVideoWithOriginal(textFile);
    const process = jest.spyOn(processingService, 'process');

    await enqueue(video.id);

    const failed = await waitForStatus(video, VideoStatus.ERROR);
    expect(failed.failure_reason).toBe('INVALID_MEDIA');
    expect(failed.thumbnail_key).toBeNull();
    // Longer than the wait before a second try would start.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(process).toHaveBeenCalledTimes(1);
    const job = await queue.getJob(video.id);
    expect(job).toBeDefined();
    expect(await job!.getState()).toBe('failed');
    expect(job!.attemptsMade).toBe(1);
    const failedJobs = await queue.getFailed();
    expect(failedJobs.map((failedJob) => failedJob.id)).toEqual([video.id]);
  }, 30_000);

  it('should run the job 3 times and end in PROCESSING_FAILED when storage is unavailable every time', async () => {
    const video = await createVideoWithOriginal(validVideo);
    const process = jest.spyOn(processingService, 'process');
    jest
      .spyOn(storageService, 'presignDownload')
      .mockResolvedValue(UNREACHABLE_URL);

    await enqueue(video.id);

    const failed = await waitForStatus(video, VideoStatus.ERROR);
    expect(failed.failure_reason).toBe('PROCESSING_FAILED');
    expect(failed.thumbnail_key).toBeNull();
    expect(process).toHaveBeenCalledTimes(3);
    const job = await queue.getJob(video.id);
    expect(await job!.getState()).toBe('failed');
    expect(job!.attemptsMade).toBe(3);
  }, 30_000);

  it('should end in ready when the first try fails for unavailability and the second works', async () => {
    const video = await createVideoWithOriginal(validVideo);
    const process = jest.spyOn(processingService, 'process');
    jest
      .spyOn(storageService, 'presignDownload')
      .mockResolvedValueOnce(UNREACHABLE_URL);
    const completed = completionOf(video.id);

    await enqueue(video.id);

    await completed;
    const processed = await videoRepository.findOneByOrFail({ id: video.id });
    expect(processed.status).toBe(VideoStatus.READY);
    expect(processed.failure_reason).toBeNull();
    expect(processed.video_codec).toBe('h264');
    expect(processed.thumbnail_key).toBe(thumbnailObjectKey(video.id));
    expect(process).toHaveBeenCalledTimes(2);
  }, 30_000);

  it('should complete a job for a video already ready without changing it or writing the thumbnail again', async () => {
    const video = await createVideoWithOriginal(validVideo, {
      status: VideoStatus.READY,
    });
    const putThumbnail = jest.spyOn(storageService, 'putThumbnail');
    const completed = completionOf(video.id);

    await enqueue(video.id);

    await completed;
    const unchanged = await videoRepository.findOneByOrFail({ id: video.id });
    expect(unchanged.status).toBe(VideoStatus.READY);
    expect(unchanged.thumbnail_key).toBeNull();
    expect(unchanged.updated_at).toEqual(video.updated_at);
    expect(putThumbnail).not.toHaveBeenCalled();
    expect(await queue.getFailedCount()).toBe(0);
  }, 30_000);
});
