import { createReadStream } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  createTestMediaDir,
  generateTestAudio,
  generateTestVideo,
  removeTestMediaDir,
  writeTestTextFile,
} from '../test/media';
import { FfprobeService } from './ffprobe.service';
import { InvalidMediaError } from './media.errors';
import { MediaModule } from './media.module';
import { ProcessFailedError } from './process-runner';

describe('FfprobeService (integration)', () => {
  let module: TestingModule;
  let ffprobe: FfprobeService;
  let dir: string;
  let videoWithAudio: string;
  let videoWithoutAudio: string;
  let audioOnly: string;
  let textFile: string;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [MediaModule],
    }).compile();
    ffprobe = module.get(FfprobeService);

    dir = await createTestMediaDir();
    videoWithAudio = await generateTestVideo(dir, { name: 'with-audio.mp4' });
    videoWithoutAudio = await generateTestVideo(dir, {
      name: 'without-audio.mp4',
      withAudio: false,
    });
    audioOnly = await generateTestAudio(dir);
    textFile = await writeTestTextFile(dir);

    // Serves the files of the directory over HTTP, the way the worker reads
    // a video from storage.
    server = createServer((req, res) => {
      const stream = createReadStream(join(dir, (req.url ?? '/').slice(1)));
      stream.on('error', () => {
        res.statusCode = 404;
        res.end();
      });
      stream.pipe(res);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await removeTestMediaDir(dir);
    await module?.close();
  });

  describe('metadata', () => {
    it('should read the metadata of a video with audio', async () => {
      const metadata = await ffprobe.probe(videoWithAudio);

      expect(metadata.durationSeconds).toBeGreaterThan(1.9);
      expect(metadata.durationSeconds).toBeLessThan(2.2);
      expect(metadata.width).toBe(320);
      expect(metadata.height).toBe(240);
      expect(metadata.videoCodec).toBe('h264');
      expect(metadata.audioCodec).toBe('aac');
      expect(metadata.frameRate).toBe(25);
      expect(metadata.bitrate).toBeGreaterThan(0);
      expect(Number.isInteger(metadata.bitrate)).toBe(true);
      expect(metadata.containerFormat).toContain('mp4');
    });

    it('should report no audio codec for a video without an audio track', async () => {
      const metadata = await ffprobe.probe(videoWithoutAudio);

      expect(metadata.audioCodec).toBeNull();
      expect(metadata.videoCodec).toBe('h264');
      expect(metadata.width).toBe(320);
      expect(metadata.height).toBe(240);
      expect(metadata.frameRate).toBe(25);
      expect(metadata.durationSeconds).toBeGreaterThan(1.9);
      expect(metadata.bitrate).toBeGreaterThan(0);
      expect(metadata.containerFormat).toContain('mp4');
    });

    it('should read the other dimensions and frame rate a video has', async () => {
      const other = await generateTestVideo(dir, {
        name: 'other.mp4',
        width: 640,
        height: 360,
        frameRate: 30,
        durationSeconds: 1,
        withAudio: false,
      });

      const metadata = await ffprobe.probe(other);

      expect(metadata.width).toBe(640);
      expect(metadata.height).toBe(360);
      expect(metadata.frameRate).toBe(30);
      expect(metadata.durationSeconds).toBeGreaterThan(0.9);
      expect(metadata.durationSeconds).toBeLessThan(1.2);
    });

    it('should read a video served over HTTP', async () => {
      const metadata = await ffprobe.probe(`${baseUrl}/with-audio.mp4`);

      expect(metadata.width).toBe(320);
      expect(metadata.videoCodec).toBe('h264');
      expect(metadata.audioCodec).toBe('aac');
    });
  });

  describe('invalid media', () => {
    it('should fail with InvalidMediaError for a text file', async () => {
      await expect(ffprobe.probe(textFile)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should fail with InvalidMediaError for a file with audio only', async () => {
      await expect(ffprobe.probe(audioOnly)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should fail with InvalidMediaError for a text file served over HTTP', async () => {
      await expect(
        ffprobe.probe(`${baseUrl}/not-a-video.mp4`),
      ).rejects.toBeInstanceOf(InvalidMediaError);
    });
  });

  describe('failures that are not about the media', () => {
    it('should fail with ProcessFailedError for a file that does not exist', async () => {
      const failure = ffprobe.probe(join(dir, 'missing.mp4'));

      await expect(failure).rejects.toBeInstanceOf(ProcessFailedError);
      await expect(failure).rejects.not.toBeInstanceOf(InvalidMediaError);
    });

    it('should fail with ProcessFailedError when the server answers 404', async () => {
      await expect(
        ffprobe.probe(`${baseUrl}/missing.mp4`),
      ).rejects.toBeInstanceOf(ProcessFailedError);
    });

    it('should fail with ProcessFailedError when the server cannot be reached', async () => {
      // Port 1 of the loopback address: nothing listens there.
      await expect(
        ffprobe.probe('http://127.0.0.1:1/video.mp4'),
      ).rejects.toBeInstanceOf(ProcessFailedError);
    });
  });
});
