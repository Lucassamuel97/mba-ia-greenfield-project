import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FfmpegService } from '../../media/ffmpeg.service';
import { FfprobeService } from '../../media/ffprobe.service';
import { thumbnailTimestamp } from '../../media/thumbnail-position.util';
import {
  originalObjectKey,
  thumbnailObjectKey,
} from '../../storage/storage.constants';
import { StorageService } from '../../storage/storage.service';
import { Video, VideoStatus } from '../entities/video.entity';
import type { VideoFailureReason } from './video-processing.constants';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly ffprobeService: FfprobeService,
    private readonly ffmpegService: FfmpegService,
  ) {}

  /**
   * Extracts the metadata of an uploaded video, stores its thumbnail and
   * moves it to `ready`. Does nothing when the video does not exist or is
   * not in `processing`, so running the same job twice is harmless.
   *
   * @throws InvalidMediaError when the stored file is not a readable video
   */
  async process(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
    });
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.log(
        `Skipping video ${videoId}: ${video ? `status is ${video.status}` : 'it does not exist'}`,
      );
      return;
    }

    // The tools read the file straight from storage, over HTTP, instead of
    // downloading it: they need only its index and one frame.
    const { url } = await this.storageService.presignDownload(
      originalObjectKey(video.id),
      { audience: 'internal' },
    );
    const metadata = await this.ffprobeService.probe(url);
    const frame = await this.ffmpegService.extractFrame(
      url,
      thumbnailTimestamp(metadata.durationSeconds),
    );
    const thumbnailKey = thumbnailObjectKey(video.id);
    await this.storageService.putThumbnail(thumbnailKey, frame);

    // Only a video still in `processing` becomes `ready`: if another run of
    // this job already finished it, this update changes nothing.
    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        thumbnail_key: thumbnailKey,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        container_format: metadata.containerFormat,
        bitrate: metadata.bitrate,
        frame_rate: metadata.frameRate,
        failure_reason: null,
      },
    );
  }

  /** Moves a video whose processing gave up to `error`, with the reason. */
  async markFailed(videoId: string, reason: VideoFailureReason): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      { status: VideoStatus.ERROR, failure_reason: reason },
    );
  }
}
