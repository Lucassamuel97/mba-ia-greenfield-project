import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

// PostgreSQL error codes.
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const STRING_TOO_LONG = '22001';
const INVALID_ENUM_VALUE = '22P02';

const TEN_GIB = 10 * 1024 ** 3;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;

  async function createChannel(): Promise<Channel> {
    const suffix = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_owner_${suffix}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Channel ${suffix}`,
        nickname: `channel_${suffix}`,
        user_id: user.id,
      }),
    );
  }

  /** Only the columns a draft must have; everything else is left to defaults. */
  function buildVideo(
    channelId: string,
    overrides: Partial<Video> = {},
  ): Video {
    return videoRepository.create({
      channel_id: channelId,
      public_id: `vid${String(++counter).padStart(8, '0')}`,
      title: 'Minha Aula',
      original_filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      declared_size_bytes: 150_000_000,
      ...overrides,
    });
  }

  it('should persist a draft with defaults when only required fields are given', async () => {
    const channel = await createChannel();

    const { id } = await videoRepository.save(buildVideo(channel.id));
    const video = await videoRepository.findOneByOrFail({ id });

    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video).toMatchObject({
      size_bytes: null,
      upload_id: null,
      thumbnail_key: null,
      duration_seconds: null,
      width: null,
      height: null,
      video_codec: null,
      audio_codec: null,
      container_format: null,
      bitrate: null,
      frame_rate: null,
      failure_reason: null,
    });
    expect(video.created_at).toBeInstanceOf(Date);
    expect(video.updated_at).toBeInstanceOf(Date);
  });

  it('should reject two videos with the same public_id', async () => {
    const channel = await createChannel();
    await videoRepository.save(
      buildVideo(channel.id, { public_id: 'dQw4w9WgXcQ' }),
    );

    await expect(
      videoRepository.save(
        buildVideo(channel.id, { public_id: 'dQw4w9WgXcQ' }),
      ),
    ).rejects.toMatchObject({ driverError: { code: UNIQUE_VIOLATION } });
  });

  it('should reject a video whose channel does not exist', async () => {
    await expect(
      videoRepository.save(buildVideo(randomUUID())),
    ).rejects.toMatchObject({ driverError: { code: FOREIGN_KEY_VIOLATION } });
  });

  it('should reject a public_id longer than 11 characters', async () => {
    const channel = await createChannel();

    await expect(
      videoRepository.save(
        buildVideo(channel.id, { public_id: 'a'.repeat(12) }),
      ),
    ).rejects.toMatchObject({ driverError: { code: STRING_TOO_LONG } });
  });

  it('should reject a status outside the lifecycle', async () => {
    const channel = await createChannel();

    await expect(
      videoRepository.save(
        buildVideo(channel.id, { status: 'published' as VideoStatus }),
      ),
    ).rejects.toMatchObject({ driverError: { code: INVALID_ENUM_VALUE } });
  });

  it('should read sizes above the 32-bit range back as numbers', async () => {
    const channel = await createChannel();

    const { id } = await videoRepository.save(
      buildVideo(channel.id, {
        declared_size_bytes: TEN_GIB,
        size_bytes: TEN_GIB,
      }),
    );
    const video = await videoRepository.findOneByOrFail({ id });

    expect(video.declared_size_bytes).toBe(10737418240);
    expect(video.size_bytes).toBe(10737418240);
  });

  it('should store the metadata the worker extracts', async () => {
    const channel = await createChannel();
    const { id } = await videoRepository.save(buildVideo(channel.id));

    await videoRepository.update(id, {
      status: VideoStatus.READY,
      duration_seconds: 12.48,
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      audio_codec: 'aac',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 2_500_000,
      frame_rate: 29.97,
      thumbnail_key: `${id}/thumbnail.jpg`,
    });
    const video = await videoRepository.findOneByOrFail({ id });

    expect(video).toMatchObject({
      status: VideoStatus.READY,
      duration_seconds: 12.48,
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      audio_codec: 'aac',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 2_500_000,
      frame_rate: 29.97,
      thumbnail_key: `${id}/thumbnail.jpg`,
    });
  });

  it('should load the relation from both sides', async () => {
    const channel = await createChannel();
    const first = await videoRepository.save(buildVideo(channel.id));
    const second = await videoRepository.save(buildVideo(channel.id));

    const video = await videoRepository.findOneOrFail({
      where: { id: first.id },
      relations: ['channel'],
    });
    const owner = await channelRepository.findOneOrFail({
      where: { id: channel.id },
      relations: ['videos'],
    });

    expect(video.channel.id).toBe(channel.id);
    expect(owner.videos.map((v) => v.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });
});
