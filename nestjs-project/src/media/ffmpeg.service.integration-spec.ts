import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  createTestMediaDir,
  generateTestAudio,
  generateTestVideo,
  removeTestMediaDir,
  writeTestTextFile,
} from '../test/media';
import { FfmpegService } from './ffmpeg.service';
import { FfprobeService } from './ffprobe.service';
import { InvalidMediaError } from './media.errors';
import { MediaModule } from './media.module';
import { ProcessFailedError } from './process-runner';

const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

describe('FfmpegService (integration)', () => {
  let module: TestingModule;
  let ffmpeg: FfmpegService;
  let ffprobe: FfprobeService;
  let dir: string;
  let video: string;
  let shortVideo: string;
  let imageCounter = 0;

  /** Checks the bytes are a JPEG image and returns what ffprobe sees in it. */
  async function inspectJpeg(image: Buffer) {
    expect(image.subarray(0, 3)).toEqual(JPEG_START);
    expect(image.subarray(-2)).toEqual(JPEG_END);

    const path = join(dir, `frame-${++imageCounter}.jpg`);
    await writeFile(path, image);
    return ffprobe.probe(path);
  }

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [MediaModule],
    }).compile();
    ffmpeg = module.get(FfmpegService);
    ffprobe = module.get(FfprobeService);

    dir = await createTestMediaDir();
    video = await generateTestVideo(dir, { name: 'video.mp4' });
    shortVideo = await generateTestVideo(dir, {
      name: 'short.mp4',
      durationSeconds: 0.5,
      withAudio: false,
    });
  }, 60_000);

  afterAll(async () => {
    await removeTestMediaDir(dir);
    await module?.close();
  });

  describe('frame inside the duration', () => {
    it('should return a JPEG image with the dimensions of the video', async () => {
      const frame = await ffmpeg.extractFrame(video, 1);

      const image = await inspectJpeg(frame);
      expect(image.videoCodec).toBe('mjpeg');
      expect(image.width).toBe(320);
      expect(image.height).toBe(240);
    });

    it('should return different frames for different instants', async () => {
      const early = await ffmpeg.extractFrame(video, 0.2);
      const late = await ffmpeg.extractFrame(video, 1.6);

      await inspectJpeg(early);
      await inspectJpeg(late);
      expect(early.equals(late)).toBe(false);
    });
  });

  describe('instant past the end of the video', () => {
    it('should fall back to the first frame, without failing', async () => {
      const firstFrame = await ffmpeg.extractFrame(shortVideo, 0);

      const frame = await ffmpeg.extractFrame(shortVideo, 1);

      const image = await inspectJpeg(frame);
      expect(image.width).toBe(320);
      expect(image.height).toBe(240);
      expect(frame.equals(firstFrame)).toBe(true);
    });
  });

  describe('invalid media', () => {
    it('should fail with InvalidMediaError for a text file', async () => {
      const textFile = await writeTestTextFile(dir);

      await expect(ffmpeg.extractFrame(textFile, 1)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should fail with InvalidMediaError for a file with audio only', async () => {
      const audioOnly = await generateTestAudio(dir);

      await expect(ffmpeg.extractFrame(audioOnly, 1)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });
  });

  describe('failures that are not about the media', () => {
    it('should fail with ProcessFailedError for a file that does not exist', async () => {
      const failure = ffmpeg.extractFrame(join(dir, 'missing.mp4'), 1);

      await expect(failure).rejects.toBeInstanceOf(ProcessFailedError);
      await expect(failure).rejects.not.toBeInstanceOf(InvalidMediaError);
    });
  });
});
