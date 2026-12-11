import { Injectable } from '@nestjs/common';
import { FFPROBE_COMMAND, FFPROBE_TIMEOUT_MS } from './media.constants';
import { InvalidMediaError, isInvalidMediaFailure } from './media.errors';
import { runProcess } from './process-runner';

/** What is known about a video file. A field is `null` when the file does not tell. */
export interface MediaMetadata {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  /** `null` when the file has no audio track. */
  audioCodec: string | null;
  /** Names of the container, as ffprobe reports them (e.g. `mov,mp4,m4a,3gp,3g2,mj2`). */
  containerFormat: string | null;
  /** Bits per second. */
  bitrate: number | null;
  /** Frames per second. */
  frameRate: number | null;
}

// The part of the ffprobe JSON output this service reads. Numbers come as
// strings, and a value the file does not carry is absent or "N/A".
interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

function positiveNumber(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Turns a rate written as a fraction, like "30000/1001", into a number. */
function parseRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [numerator, denominator = '1'] = rate.split('/');
  const value = Number.parseFloat(numerator) / Number.parseFloat(denominator);
  return Number.isFinite(value) && value > 0 ? value : null;
}

// Cover art embedded in an audio file is reported as a video stream.
function isRealVideoStream(stream: FfprobeStream): boolean {
  return (
    stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1
  );
}

@Injectable()
export class FfprobeService {
  /**
   * Reads the metadata of a video from a local path or an HTTP URL.
   *
   * @throws InvalidMediaError when the input is not readable media or has no video stream
   * @throws ProcessFailedError when ffprobe fails for another reason or times out
   */
  async probe(input: string): Promise<MediaMetadata> {
    const output = await this.runFfprobe(input);

    const streams = output.streams ?? [];
    const video = streams.find(isRealVideoStream);
    if (!video) {
      throw new InvalidMediaError('The file has no video stream');
    }
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    const bitrate = positiveNumber(output.format?.bit_rate);

    return {
      durationSeconds:
        positiveNumber(output.format?.duration) ??
        positiveNumber(video.duration),
      width: positiveNumber(video.width),
      height: positiveNumber(video.height),
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      containerFormat: output.format?.format_name ?? null,
      bitrate: bitrate === null ? null : Math.round(bitrate),
      frameRate:
        parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate),
    };
  }

  private async runFfprobe(input: string): Promise<FfprobeOutput> {
    let stdout: Buffer;
    try {
      ({ stdout } = await runProcess(
        FFPROBE_COMMAND,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          '-i',
          input,
        ],
        { timeoutMs: FFPROBE_TIMEOUT_MS },
      ));
    } catch (error) {
      if (isInvalidMediaFailure(error)) {
        throw new InvalidMediaError('The file is not readable media', {
          cause: error,
        });
      }
      throw error;
    }
    return JSON.parse(stdout.toString('utf8')) as FfprobeOutput;
  }
}
