import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediaModule } from '../../media/media.module';
import { StorageModule } from '../../storage/storage.module';
import { Video } from '../entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

/**
 * Consumes the video processing queue. Only the worker process loads this
 * module: importing it into `AppModule` would make the API process videos.
 */
@Module({
  imports: [
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
    TypeOrmModule.forFeature([Video]),
    StorageModule,
    MediaModule,
  ],
  providers: [VideoProcessingService, VideoProcessor],
})
export class VideoProcessingWorkerModule {}
