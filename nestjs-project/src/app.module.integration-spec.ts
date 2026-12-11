import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { AppModule } from './app.module';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { createTestQueueConfig, emptyTestQueue } from './test/queue';
import { createTestStorageConfig, removeTestBuckets } from './test/storage';
import { VIDEO_PROCESSING_QUEUE } from './videos/processing/video-processing.constants';
import { VideoProcessingProducer } from './videos/processing/video-processing.producer';
import { VideoProcessingService } from './videos/processing/video-processing.service';
import { VideoProcessor } from './videos/processing/video.processor';

describe('AppModule (integration)', () => {
  const storageTestConfig = createTestStorageConfig();
  let module: TestingModule;
  let queue: Queue;

  beforeAll(async () => {
    await removeTestBuckets(storageTestConfig);
    module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig)
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();
    module.useLogger(false);
    await module.init();
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE), {
      strict: false,
    });
    await emptyTestQueue(queue);
  }, 30_000);

  afterAll(async () => {
    await module?.close();
    await removeTestBuckets(storageTestConfig);
  });

  it('should publish to the video queue', () => {
    expect(
      module.get(VideoProcessingProducer, { strict: false }),
    ).toBeInstanceOf(VideoProcessingProducer);
  });

  it('should not contain the video processor or its service', () => {
    expect(() => module.get(VideoProcessor, { strict: false })).toThrow();
    expect(() =>
      module.get(VideoProcessingService, { strict: false }),
    ).toThrow();
  });

  it('should not connect any worker to the video queue', async () => {
    // Long enough for a worker, if the API had one, to register itself.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(await queue.getWorkers()).toEqual([]);
  });
});
