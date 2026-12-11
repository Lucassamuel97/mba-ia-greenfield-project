import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import { InvalidMediaError } from '../../media/media.errors';
import {
  PROCESS_VIDEO_JOB_OPTIONS,
  type ProcessVideoJobData,
} from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';
import {
  finalFailureReason,
  InvalidMediaJobError,
  VideoProcessor,
} from './video.processor';

const VIDEO_ID = 'video-id';

function makeJob(attemptsMade: number, attempts: number | undefined = 3) {
  return {
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts: { ...PROCESS_VIDEO_JOB_OPTIONS, attempts },
  } as unknown as Job<ProcessVideoJobData>;
}

describe('VideoProcessor', () => {
  let module: TestingModule;
  let processor: VideoProcessor;
  const videoProcessingService = {
    process: jest.fn(),
    markFailed: jest.fn(),
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideoProcessingService, useValue: videoProcessingService },
      ],
    }).compile();
    module.useLogger(false);
    processor = module.get(VideoProcessor);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    videoProcessingService.process.mockResolvedValue(undefined);
    videoProcessingService.markFailed.mockResolvedValue(undefined);
  });

  describe('process', () => {
    it('should process the video the job names', async () => {
      await processor.process(makeJob(0));

      expect(videoProcessingService.process).toHaveBeenCalledWith(VIDEO_ID);
    });

    it('should turn InvalidMediaError into an unrecoverable error', async () => {
      videoProcessingService.process.mockRejectedValue(
        new InvalidMediaError('The file has no video stream'),
      );

      const failure = processor.process(makeJob(0));

      await expect(failure).rejects.toBeInstanceOf(UnrecoverableError);
      await expect(failure).rejects.toBeInstanceOf(InvalidMediaJobError);
      await expect(failure).rejects.toThrow('The file has no video stream');
    });

    it('should let any other error through unchanged, so the queue retries', async () => {
      const storageDown = new Error('storage is down');
      videoProcessingService.process.mockRejectedValue(storageDown);

      const failure = processor.process(makeJob(0));

      await expect(failure).rejects.toBe(storageDown);
      await expect(failure).rejects.not.toBeInstanceOf(UnrecoverableError);
    });
  });

  describe('finalFailureReason', () => {
    it.each([1, 2])(
      'should not be final after try %d of 3 with an ordinary error',
      (attemptsMade) => {
        expect(
          finalFailureReason(makeJob(attemptsMade), new Error('boom')),
        ).toBeNull();
      },
    );

    it('should be PROCESSING_FAILED after the last try', () => {
      expect(finalFailureReason(makeJob(3), new Error('boom'))).toBe(
        'PROCESSING_FAILED',
      );
    });

    it('should be INVALID_MEDIA for an invalid media error, even on the first try', () => {
      expect(
        finalFailureReason(makeJob(1), new InvalidMediaJobError('not a video')),
      ).toBe('INVALID_MEDIA');
    });

    it('should be PROCESSING_FAILED for a job the queue gave up on for stalling', () => {
      expect(
        finalFailureReason(
          makeJob(1),
          new UnrecoverableError('job stalled more than allowable limit'),
        ),
      ).toBe('PROCESSING_FAILED');
    });

    it('should treat a job without a number of tries as having a single one', () => {
      const job = {
        attemptsMade: 1,
        opts: {},
      } as Pick<Job, 'attemptsMade' | 'opts'>;

      expect(finalFailureReason(job, new Error('boom'))).toBe(
        'PROCESSING_FAILED',
      );
    });
  });

  describe('failed event', () => {
    it('should not mark the video while the queue will still retry', async () => {
      await processor.onFailed(makeJob(1), new Error('storage is down'));

      expect(videoProcessingService.markFailed).not.toHaveBeenCalled();
    });

    it('should mark the video as PROCESSING_FAILED when the tries run out', async () => {
      await processor.onFailed(makeJob(3), new Error('storage is down'));

      expect(videoProcessingService.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'PROCESSING_FAILED',
      );
    });

    it('should mark the video as INVALID_MEDIA for an invalid media failure', async () => {
      await processor.onFailed(
        makeJob(1),
        new InvalidMediaJobError('not a video'),
      );

      expect(videoProcessingService.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'INVALID_MEDIA',
      );
    });

    it('should mark the video as PROCESSING_FAILED when the job stalled too many times', async () => {
      await processor.onFailed(
        makeJob(0),
        new UnrecoverableError('job stalled more than allowable limit'),
      );

      expect(videoProcessingService.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'PROCESSING_FAILED',
      );
    });

    it('should do nothing when the queue does not say which job failed', async () => {
      await expect(
        processor.onFailed(undefined, new Error('boom')),
      ).resolves.toBeUndefined();

      expect(videoProcessingService.markFailed).not.toHaveBeenCalled();
    });

    it('should not throw when marking the video fails', async () => {
      videoProcessingService.markFailed.mockRejectedValue(
        new Error('database is down'),
      );

      await expect(
        processor.onFailed(makeJob(3), new Error('storage is down')),
      ).resolves.toBeUndefined();
    });
  });
});
