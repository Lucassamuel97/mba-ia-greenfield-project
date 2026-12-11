import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../media/process-runner';

const GENERATION_TIMEOUT_MS = 60_000;

export interface TestVideoOptions {
  /** File name inside the directory. Default `video.mp4`. */
  name?: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  /** Adds an AAC audio track. Default `true`. */
  withAudio?: boolean;
}

/** A new, empty directory for the media files of a test suite. */
export async function createTestMediaDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'streamtube-media-'));
}

/** Removes the directory and everything in it. Call it in `afterAll`. */
export async function removeTestMediaDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

async function ffmpeg(args: string[]): Promise<void> {
  await runProcess('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], {
    timeoutMs: GENERATION_TIMEOUT_MS,
  });
}

/**
 * Generates a tiny MP4 (H.264, optionally with AAC audio) from FFmpeg's own
 * test sources, so no binary fixture has to live in the repository. The
 * index goes at the start of the file, so it can be read over plain HTTP.
 * Returns the path of the file.
 */
export async function generateTestVideo(
  dir: string,
  options: TestVideoOptions = {},
): Promise<string> {
  const {
    name = 'video.mp4',
    durationSeconds = 2,
    width = 320,
    height = 240,
    frameRate = 25,
    withAudio = true,
  } = options;
  const path = join(dir, name);
  const duration = String(durationSeconds);

  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${duration}:size=${width}x${height}:rate=${frameRate}`,
    ...(withAudio
      ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`]
      : []),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    ...(withAudio ? ['-c:a', 'aac', '-shortest'] : []),
    '-movflags',
    '+faststart',
    path,
  ]);
  return path;
}

/** Generates a file with an audio track only (AAC in an MP4 container). */
export async function generateTestAudio(
  dir: string,
  name = 'audio.m4a',
  durationSeconds = 2,
): Promise<string> {
  const path = join(dir, name);
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${durationSeconds}`,
    '-c:a',
    'aac',
    path,
  ]);
  return path;
}

/** Writes a text file with a video extension: not media at all. */
export async function writeTestTextFile(
  dir: string,
  name = 'not-a-video.mp4',
): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, 'isto não é um vídeo\n');
  return path;
}
