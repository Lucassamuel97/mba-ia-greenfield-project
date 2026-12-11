import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { AppController } from './app.controller';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { createTestQueueConfig, emptyTestQueue } from './test/queue';
import { createTestStorageConfig, removeTestBuckets } from './test/storage';
import { waitFor } from './test/video-processing';
import { Video } from './videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './videos/processing/video-processing.constants';
import { VideoProcessor } from './videos/processing/video.processor';
import { VideosController } from './videos/videos.controller';
import { WorkerModule } from './worker.module';

describe('WorkerModule (integration)', () => {
  const storageTestConfig = createTestStorageConfig();
  let module: TestingModule | undefined;

  async function startWorkerContext(): Promise<TestingModule> {
    const compiled = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();
    compiled.useLogger(false);
    // init() is what the worker entrypoint triggers: it connects to the
    // database, creates the buckets and starts the queue worker.
    await compiled.init();
    return compiled;
  }

  const queueOf = (context: TestingModule) =>
    context.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE), {
      strict: false,
    });

  beforeAll(async () => {
    await removeTestBuckets(storageTestConfig);
  });

  afterEach(async () => {
    await module?.close();
    module = undefined;
  });

  afterAll(async () => {
    await removeTestBuckets(storageTestConfig);
  });

  it('should start with the configuration, the database and exactly one worker on the video queue', async () => {
    module = await startWorkerContext();
    const queue = queueOf(module);
    await emptyTestQueue(queue);

    const workers = await waitFor(
      () => queue.getWorkers(),
      (found) => found.length > 0,
    );

    expect(workers).toHaveLength(1);
    expect(
      module.get(VideoProcessor, { strict: false }).worker.isRunning(),
    ).toBe(true);
    const dataSource = module.get(DataSource);
    expect(dataSource.isInitialized).toBe(true);
    // With only the entities the worker registers, the mapping must be
    // complete enough to query videos.
    await expect(dataSource.getRepository(Video).count()).resolves.toEqual(
      expect.any(Number),
    );
  }, 30_000);

  it('should not contain the HTTP controllers of the API', async () => {
    module = await startWorkerContext();

    expect(() => module!.get(VideosController, { strict: false })).toThrow();
    expect(() => module!.get(AppController, { strict: false })).toThrow();
  }, 30_000);

  it('should close leaving no worker, no database connection and nothing pending', async () => {
    const context = await startWorkerContext();
    const worker = context.get(VideoProcessor, { strict: false }).worker;
    const dataSource = context.get(DataSource);
    await waitFor(
      () => queueOf(context).getWorkers(),
      (found) => found.length > 0,
    );

    await context.close();

    expect(worker.isRunning()).toBe(false);
    expect(dataSource.isInitialized).toBe(false);

    // A second context sees the queue without the worker that was closed.
    module = await startWorkerContext();
    const workers = await waitFor(
      () => queueOf(module!).getWorkers(),
      (found) => found.length > 0,
    );
    expect(workers).toHaveLength(1);
  }, 30_000);
});
