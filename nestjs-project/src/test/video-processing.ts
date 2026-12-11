import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { readFile } from 'node:fs/promises';
import type { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import type { StorageConfig } from '../storage/s3-client.factory';
import { originalObjectKey } from '../storage/storage.constants';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';

/** Every entity the schema of a video processing test needs. */
export const VIDEO_PROCESSING_TEST_ENTITIES = [
  User,
  Channel,
  Video,
  RefreshToken,
  VerificationToken,
];

let counter = 0;

/**
 * Inserts a video the way the API leaves it when an upload completes — in
 * `processing`, unless overridden — together with the user and the channel
 * that own it.
 */
export async function createTestVideo(
  dataSource: DataSource,
  overrides: Partial<Video> = {},
): Promise<Video> {
  const suffix = `${process.pid}_${++counter}`;
  const user = await dataSource.getRepository(User).save(
    dataSource.getRepository(User).create({
      email: `video_processing_${suffix}@example.com`,
      password: 'hashed',
    }),
  );
  const channel = await dataSource.getRepository(Channel).save(
    dataSource.getRepository(Channel).create({
      name: `Channel ${suffix}`,
      nickname: `video_proc_${suffix}`,
      user_id: user.id,
    }),
  );
  const videos = dataSource.getRepository(Video);
  const { id } = await videos.save(
    videos.create({
      channel_id: channel.id,
      public_id: `v${String(counter).padStart(10, '0')}`,
      title: 'Minha Aula',
      original_filename: 'Minha Aula.mp4',
      content_type: 'video/mp4',
      declared_size_bytes: 1024,
      size_bytes: 1024,
      status: VideoStatus.PROCESSING,
      ...overrides,
    }),
  );
  return videos.findOneByOrFail({ id });
}

/** Stores a local file as the original of a video, as a finished upload would. */
export async function storeTestOriginal(
  client: S3Client,
  config: StorageConfig,
  videoId: string,
  filePath: string,
): Promise<void> {
  await client.send(
    new PutObjectCommand({
      Bucket: config.videosBucket,
      Key: originalObjectKey(videoId),
      Body: await readFile(filePath),
    }),
  );
}

/**
 * Reads a value again and again until it satisfies the condition. Fails
 * when the timeout passes first.
 */
export async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Condition not met after ${timeoutMs} ms; last value: ${JSON.stringify(value)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
