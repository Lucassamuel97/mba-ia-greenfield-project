import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import queueConfig from '../../config/queue.config';
import {
  createTestQueueConfig,
  emptyTestQueue,
  TEST_QUEUE_PREFIX,
  type QueueConfig,
} from '../../test/queue';
import { VideoProcessingQueueModule } from './video-processing-queue.module';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';
import { VideoProcessingProducer } from './video-processing.producer';

describe('VideoProcessingProducer (integration)', () => {
  let module: TestingModule;
  let queue: Queue<ProcessVideoJobData>;
  let producer: VideoProcessingProducer;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        BullModule.forRootAsync({
          inject: [queueConfig.KEY],
          useFactory: (config: QueueConfig) => ({
            connection: { host: config.host, port: config.port },
            prefix: config.prefix,
          }),
        }),
        VideoProcessingQueueModule,
      ],
    })
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();

    queue = module.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );
    producer = module.get(VideoProcessingProducer);
    // Start from an empty queue, whatever a previous run left.
    await emptyTestQueue(queue);
  });

  afterEach(async () => {
    await emptyTestQueue(queue);
  });

  afterAll(async () => {
    await module.close();
  });

  it('should register the queue under the test prefix without any worker', async () => {
    expect(queue.name).toBe(VIDEO_PROCESSING_QUEUE);
    expect(queue.opts.prefix).toBe(TEST_QUEUE_PREFIX);
    expect(await queue.getWorkers()).toEqual([]);
  });

  it('should add the job with the video id, the payload and the retry options', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.id).toBe(videoId);
    expect(job!.name).toBe(PROCESS_VIDEO_JOB);
    expect(job!.data).toEqual({ videoId });
    expect(job!.opts.attempts).toBe(3);
    expect(job!.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
    expect(job!.opts.removeOnComplete).toBe(true);
    expect(job!.opts.removeOnFail).toBe(false);
    expect(await job!.getState()).toBe('waiting');
  });

  it('should keep a single job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    const jobs = await queue.getJobs();
    expect(jobs.map((job) => job.id)).toEqual([videoId]);
  });

  it('should add one job per video', async () => {
    const first = randomUUID();
    const second = randomUUID();

    await producer.enqueue(first);
    await producer.enqueue(second);

    const jobs = await queue.getJobs();
    expect(jobs.map((job) => job.id).sort()).toEqual([first, second].sort());
  });
});
