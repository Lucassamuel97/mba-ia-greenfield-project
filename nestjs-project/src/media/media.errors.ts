import { ProcessFailedError } from './process-runner';

/**
 * The input is not a readable media file, or it has no video stream. Trying
 * again cannot help: the file itself is the problem.
 *
 * Every other failure of the tools — file or network errors, a timeout —
 * stays a `ProcessFailedError`, which may succeed on a retry.
 */
export class InvalidMediaError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'InvalidMediaError';
  }
}

// FFmpeg and ffprobe exit with code 1 for any failure; what tells the causes
// apart is the message. This is the text of AVERROR_INVALIDDATA, printed
// when the content cannot be parsed as media.
const INVALID_DATA_MESSAGE = 'Invalid data found when processing input';
// Printed by ffmpeg when the input has no stream of the requested kind.
const NO_MATCHING_STREAM_MESSAGE = 'matches no streams';

/** Whether a failed run means the input itself is not usable media. */
export function isInvalidMediaFailure(error: unknown): boolean {
  return (
    error instanceof ProcessFailedError &&
    !error.timedOut &&
    (error.stderrTail.includes(INVALID_DATA_MESSAGE) ||
      error.stderrTail.includes(NO_MATCHING_STREAM_MESSAGE))
  );
}
