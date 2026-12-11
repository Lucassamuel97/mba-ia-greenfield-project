import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { InvalidMediaError } from '../../media/media.errors';
import {
  VIDEO_FAILURE_REASONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
  type VideoFailureReason,
} from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';

/**
 * Thrown by the processor when the stored file is not a readable video.
 * Being an `UnrecoverableError`, it makes the queue fail the job at once,
 * without the remaining tries.
 */
export class InvalidMediaJobError extends UnrecoverableError {}

/**
 * Why a failed job will not run again, or `null` when the queue will still
 * retry it.
 *
 * The worker emits `failed` after every failed try, with `attemptsMade`
 * already counting that try. The failure is final when the error is
 * unrecoverable — which is also how the queue fails a job that stalled too
 * many times — or when no tries are left.
 */
export function finalFailureReason(
  job: Pick<Job, 'attemptsMade' | 'opts'>,
  error: Error,
): VideoFailureReason | null {
  if (error instanceof InvalidMediaJobError) {
    return VIDEO_FAILURE_REASONS.INVALID_MEDIA;
  }
  const isUnrecoverable =
    error instanceof UnrecoverableError || error.name === 'UnrecoverableError';
  if (isUnrecoverable || job.attemptsMade >= (job.opts.attempts ?? 1)) {
    return VIDEO_FAILURE_REASONS.PROCESSING_FAILED;
  }
  return null;
}

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(private readonly videoProcessingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    try {
      await this.videoProcessingService.process(job.data.videoId);
    } catch (error) {
      if (error instanceof InvalidMediaError) {
        throw new InvalidMediaJobError(error.message);
      }
      throw error;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) {
      this.logger.error(
        `A job failed and the queue could not tell which: ${error.message}`,
      );
      return;
    }

    const { videoId } = job.data;
    const reason = finalFailureReason(job, error);
    if (reason === null) {
      this.logger.warn(
        `Processing of video ${videoId} failed on try ${job.attemptsMade} and will be retried: ${error.message}`,
      );
      return;
    }

    this.logger.error(
      `Processing of video ${videoId} failed for good (${reason}): ${error.message}`,
    );
    try {
      await this.videoProcessingService.markFailed(videoId, reason);
    } catch (markError) {
      // An event handler has no caller to report to: throwing here would be
      // an unhandled rejection in the worker process.
      this.logger.error(
        `Could not mark video ${videoId} as failed`,
        markError instanceof Error ? markError.stack : String(markError),
      );
    }
  }
}
