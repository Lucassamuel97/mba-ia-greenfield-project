import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export interface ProcessVideoJobData {
  /** Internal id of the video (`videos.id`), never the public id. */
  videoId: string;
}

// Three tries in total, waiting 5 s and then 10 s between them. A job that
// succeeds is removed; one that fails stays in the queue for inspection.
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: false,
} satisfies JobsOptions;
