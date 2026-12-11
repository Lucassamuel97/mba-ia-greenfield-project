import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from './channels/entities/channel.entity';
import {
  createConfigRootModule,
  createDatabaseRootModule,
  createQueueRootModule,
} from './config/root-modules';
import { User } from './users/entities/user.entity';
import { VideoProcessingWorkerModule } from './videos/processing/video-processing-worker.module';

/**
 * Root module of the video worker process: the same configuration, database
 * and queue connection as the API, with the queue consumer in place of the
 * HTTP modules.
 */
@Module({
  imports: [
    createConfigRootModule(),
    createDatabaseRootModule(),
    createQueueRootModule(),
    // The connection loads only the entities some module registers. The
    // worker uses `Video` alone, but `Video` relates to `Channel`, and
    // `Channel` to `User`: without them the connection does not start.
    TypeOrmModule.forFeature([Channel, User]),
    VideoProcessingWorkerModule,
  ],
})
export class WorkerModule {}
