import { Injectable } from '@nestjs/common';
import {
  FFMPEG_COMMAND,
  FFMPEG_TIMEOUT_MS,
  THUMBNAIL_JPEG_QUALITY,
} from './media.constants';
import { InvalidMediaError, isInvalidMediaFailure } from './media.errors';
import { runProcess } from './process-runner';

@Injectable()
export class FfmpegService {
  /**
   * Extracts the frame at the given instant of a video, read from a local
   * path or an HTTP URL, as a JPEG image. When the video has no frame at
   * that instant — it is shorter than that — the first frame is returned.
   *
   * @throws InvalidMediaError when the input is not readable media or has no video frame
   * @throws ProcessFailedError when ffmpeg fails for another reason or times out
   */
  async extractFrame(input: string, atSeconds: number): Promise<Buffer> {
    const frame = await this.frameAt(input, atSeconds);
    if (frame.length > 0) {
      return frame;
    }

    const firstFrame = atSeconds > 0 ? await this.frameAt(input, 0) : frame;
    if (firstFrame.length === 0) {
      throw new InvalidMediaError('The file has no video frame to extract');
    }
    return firstFrame;
  }

  /** The frame at an instant, or an empty buffer when there is none there. */
  private async frameAt(input: string, atSeconds: number): Promise<Buffer> {
    try {
      const { stdout } = await runProcess(
        FFMPEG_COMMAND,
        [
          '-v',
          'error',
          '-nostdin',
          // Before the input, so ffmpeg seeks instead of decoding from the
          // start: over HTTP it reads only the region around the frame.
          '-ss',
          String(Math.max(0, atSeconds)),
          '-i',
          input,
          '-map',
          '0:v:0',
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-c:v',
          'mjpeg',
          '-q:v',
          String(THUMBNAIL_JPEG_QUALITY),
          'pipe:1',
        ],
        { timeoutMs: FFMPEG_TIMEOUT_MS },
      );
      return stdout;
    } catch (error) {
      if (isInvalidMediaFailure(error)) {
        throw new InvalidMediaError('The file is not a readable video', {
          cause: error,
        });
      }
      throw error;
    }
  }
}
