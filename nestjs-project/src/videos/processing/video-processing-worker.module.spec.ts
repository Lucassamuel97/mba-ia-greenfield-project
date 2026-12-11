import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import queueConfig from '../../config/queue.config';
import storageConfig from '../../config/storage.config';
import { FfmpegService } from '../../media/ffmpeg.service';
import { FfprobeService } from '../../media/ffprobe.service';
import { StorageService } from '../../storage/storage.service';
import { createTestDataSource } from '../../test/create-test-data-source';
import {
  createTestQueueConfig,
  createTestQueueRootModule,
} from '../../test/queue';
import { createTestStorageConfig } from '../../test/storage';
import { VIDEO_PROCESSING_TEST_ENTITIES } from '../../test/video-processing';
import { VideoProcessingWorkerModule } from './video-processing-worker.module';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

describe('VideoProcessingWorkerModule', () => {
  it('should compile with the queue, the database, the storage and the media tools', async () => {
    const module = await Test.createTestingModule({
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
      .useValue(createTestStorageConfig())
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();

    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    expect(module.get(VideoProcessingService)).toBeInstanceOf(
      VideoProcessingService,
    );
    expect(
      module.get(getQueueToken(VIDEO_PROCESSING_QUEUE), { strict: false }),
    ).toBeDefined();
    expect(module.get(StorageService, { strict: false })).toBeDefined();
    expect(module.get(FfprobeService, { strict: false })).toBeDefined();
    expect(module.get(FfmpegService, { strict: false })).toBeDefined();
    await module.close();
  }, 30000);
});
