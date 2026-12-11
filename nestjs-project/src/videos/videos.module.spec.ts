import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { createTestDataSource } from '../test/create-test-data-source';
import {
  createTestQueueConfig,
  createTestQueueRootModule,
} from '../test/queue';
import { createTestStorageConfig } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoProcessingProducer } from './processing/video-processing.producer';
import { VideosController } from './videos.controller';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('VideosModule', () => {
  it('should compile with the storage, the channels, the queue and the videos configuration', async () => {
    const module = await Test.createTestingModule({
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
      .useValue(createTestStorageConfig())
      .overrideProvider(queueConfig.KEY)
      .useValue(createTestQueueConfig())
      .compile();

    expect(module.get(VideosService)).toBeDefined();
    expect(module.get(VideosController)).toBeDefined();
    expect(
      module.get(VideoProcessingProducer, { strict: false }),
    ).toBeDefined();
    await module.close();
  }, 30000);
});
