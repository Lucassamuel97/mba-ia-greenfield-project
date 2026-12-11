import { Test } from '@nestjs/testing';
import { FfmpegService } from './ffmpeg.service';
import { FfprobeService } from './ffprobe.service';
import { MediaModule } from './media.module';

describe('MediaModule', () => {
  it('should compile and provide the ffprobe and ffmpeg services', async () => {
    const module = await Test.createTestingModule({
      imports: [MediaModule],
    }).compile();

    expect(module.get(FfprobeService)).toBeInstanceOf(FfprobeService);
    expect(module.get(FfmpegService)).toBeInstanceOf(FfmpegService);
    await module.close();
  });
});
