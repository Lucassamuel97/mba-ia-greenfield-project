import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import {
  UnsupportedVideoTypeException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { MAX_PUBLIC_ID_ATTEMPTS } from './videos.constants';
import { VideosService } from './videos.service';

jest.mock('./public-id.util');

const PART_SIZE_BYTES = 64 * 1024 ** 2;
const MAX_SIZE_BYTES = 10 * 1024 ** 3;

const USER_ID = 'user-id';
const CHANNEL_ID = 'channel-id';
const UPLOAD_ID = 'upload-id';
const THUMBNAILS_URL = 'http://storage.public/thumbnails';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type PgQueryFailedError = QueryFailedError & { code: string; detail: string };
type InsertedValues = Partial<Video>;

function makeUniqueViolation(column: string): QueryFailedError {
  const error = new QueryFailedError(
    'INSERT',
    [],
    new Error('duplicate key value violates unique constraint'),
  ) as PgQueryFailedError;
  error.code = '23505';
  error.detail = `Key (${column})=(taken) already exists.`;
  return error;
}

function makeDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
  return {
    filename: 'Minha Aula.mp4',
    content_type: 'video/mp4',
    size_bytes: 150_000_000,
    ...overrides,
  };
}

describe('VideosService', () => {
  let service: VideosService;
  let publicIdCounter: number;
  /** Rows the fake database holds, by id. */
  let rows: Map<string, Video>;

  const manager = {
    query: jest.fn(),
    insert: jest.fn(),
    findOneOrFail: jest.fn(),
  };
  const dataSource = {
    transaction: jest.fn((callback: (m: typeof manager) => Promise<unknown>) =>
      callback(manager),
    ),
  };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    thumbnailPublicUrl: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };

  /** The values given to the n-th insert (1-based). */
  const insertedValues = (call = 1): InsertedValues =>
    (manager.insert.mock.calls[call - 1] as [unknown, InsertedValues])[1];

  /** The SQL statements sent through `manager.query`, in order. */
  const statements = (): string[] =>
    (manager.query.mock.calls as [string][]).map(([sql]) => sql);

  beforeEach(async () => {
    jest.resetAllMocks();
    publicIdCounter = 0;
    rows = new Map();

    jest
      .mocked(generatePublicId)
      .mockImplementation(() => `public-id-${++publicIdCounter}`);
    dataSource.transaction.mockImplementation(
      (callback: (m: typeof manager) => Promise<unknown>) => callback(manager),
    );
    // What the real database does: store the row with its defaults.
    manager.insert.mockImplementation(
      (_entity: unknown, values: InsertedValues) => {
        const now = new Date('2026-12-11T12:00:00.000Z');
        rows.set(
          values.id!,
          Object.assign(new Video(), {
            size_bytes: null,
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
            created_at: now,
            updated_at: now,
            ...values,
          }),
        );
        return Promise.resolve();
      },
    );
    manager.findOneOrFail.mockImplementation(
      (_entity: unknown, options: { where: { id: string } }) =>
        Promise.resolve(rows.get(options.where.id)),
    );
    storageService.createMultipartUpload.mockResolvedValue(UPLOAD_ID);
    storageService.thumbnailPublicUrl.mockImplementation(
      (key: string) => `${THUMBNAILS_URL}/${key}`,
    );
    channelsService.findByUserId.mockResolvedValue({
      id: CHANNEL_ID,
      user_id: USER_ID,
    } as Channel);

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: DataSource, useValue: dataSource },
        { provide: getRepositoryToken(Video), useValue: {} },
        { provide: StorageService, useValue: storageService },
        { provide: ChannelsService, useValue: channelsService },
        {
          provide: videosConfig.KEY,
          useValue: {
            maxSizeBytes: MAX_SIZE_BYTES,
            uploadPartSizeBytes: PART_SIZE_BYTES,
          },
        },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('create', () => {
    describe('content type and size', () => {
      it.each([
        'video/quicktime',
        'video/x-matroska',
        'image/png',
        'VIDEO/MP4',
      ])(
        'should reject the content type %s before writing anything',
        async (contentType) => {
          await expect(
            service.create(USER_ID, makeDto({ content_type: contentType })),
          ).rejects.toBeInstanceOf(UnsupportedVideoTypeException);

          expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
          expect(manager.insert).not.toHaveBeenCalled();
        },
      );

      it.each(['video/mp4', 'video/webm'])(
        'should accept the content type %s',
        async (contentType) => {
          const result = await service.create(
            USER_ID,
            makeDto({ content_type: contentType }),
          );

          expect(result.content_type).toBe(contentType);
        },
      );

      it('should reject a size above the limit before writing anything', async () => {
        await expect(
          service.create(USER_ID, makeDto({ size_bytes: MAX_SIZE_BYTES + 1 })),
        ).rejects.toBeInstanceOf(VideoTooLargeException);

        expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
        expect(manager.insert).not.toHaveBeenCalled();
      });

      it('should accept a size exactly at the limit', async () => {
        const result = await service.create(
          USER_ID,
          makeDto({ size_bytes: MAX_SIZE_BYTES }),
        );

        expect(result.size_bytes).toBe(MAX_SIZE_BYTES);
        expect(result.upload.part_count).toBe(160);
      });
    });

    describe('title', () => {
      it.each([
        ['Minha Aula.mp4', 'Minha Aula'],
        ['aula.final.v2.webm', 'aula.final.v2'],
        ['sem-extensao', 'sem-extensao'],
        ['.mp4', '.mp4'],
        ['termina-com-ponto.', 'termina-com-ponto'],
      ])('should derive the title of %j as %j', async (filename, title) => {
        const result = await service.create(USER_ID, makeDto({ filename }));

        expect(result.title).toBe(title);
        expect(result.original_filename).toBe(filename);
      });
    });

    describe('draft and upload', () => {
      it('should start the upload under the key of the new video and save the draft with it', async () => {
        const dto = makeDto();

        await service.create(USER_ID, dto);

        const values = insertedValues();
        expect(values.id).toMatch(UUID_PATTERN);
        expect(storageService.createMultipartUpload).toHaveBeenCalledWith(
          `${values.id}/original`,
          dto.content_type,
        );
        expect(values).toEqual({
          id: values.id,
          channel_id: CHANNEL_ID,
          public_id: 'public-id-1',
          title: 'Minha Aula',
          original_filename: dto.filename,
          content_type: dto.content_type,
          declared_size_bytes: dto.size_bytes,
          upload_id: UPLOAD_ID,
          status: VideoStatus.DRAFT,
        });
      });

      it('should create the video in the channel of the user who asked', async () => {
        await service.create(USER_ID, makeDto());

        expect(channelsService.findByUserId).toHaveBeenCalledWith(USER_ID);
        expect(insertedValues().channel_id).toBe(CHANNEL_ID);
      });

      it('should fail without starting an upload when the user has no channel', async () => {
        channelsService.findByUserId.mockResolvedValue(null);

        await expect(service.create(USER_ID, makeDto())).rejects.toThrow(
          'has no channel',
        );

        expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
        expect(manager.insert).not.toHaveBeenCalled();
      });

      it('should not save a draft when the upload cannot be started', async () => {
        const storageDown = new Error('storage is down');
        storageService.createMultipartUpload.mockRejectedValue(storageDown);

        await expect(service.create(USER_ID, makeDto())).rejects.toBe(
          storageDown,
        );

        expect(manager.insert).not.toHaveBeenCalled();
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
      });
    });

    describe('response', () => {
      it('should describe the draft without the internal ids', async () => {
        const result = await service.create(USER_ID, makeDto());

        expect(result).toEqual({
          public_id: 'public-id-1',
          title: 'Minha Aula',
          original_filename: 'Minha Aula.mp4',
          content_type: 'video/mp4',
          status: VideoStatus.DRAFT,
          size_bytes: 150_000_000,
          duration_seconds: null,
          width: null,
          height: null,
          video_codec: null,
          audio_codec: null,
          container_format: null,
          bitrate: null,
          frame_rate: null,
          thumbnail_url: null,
          failure_reason: null,
          created_at: new Date('2026-12-11T12:00:00.000Z'),
          updated_at: new Date('2026-12-11T12:00:00.000Z'),
          upload: { part_size_bytes: PART_SIZE_BYTES, part_count: 3 },
        });
        expect(storageService.thumbnailPublicUrl).not.toHaveBeenCalled();
      });

      it.each([
        [1, 1],
        [PART_SIZE_BYTES - 1, 1],
        [PART_SIZE_BYTES, 1],
        [PART_SIZE_BYTES + 1, 2],
        [150_000_000, 3],
        [MAX_SIZE_BYTES - 1, 160],
      ])(
        'should plan a file of %d bytes in %d part(s)',
        async (sizeBytes, partCount) => {
          const result = await service.create(
            USER_ID,
            makeDto({ size_bytes: sizeBytes }),
          );

          expect(result.upload).toEqual({
            part_size_bytes: PART_SIZE_BYTES,
            part_count: partCount,
          });
        },
      );
    });

    describe('public id collision', () => {
      it('should try again with another public id, each try in its own savepoint', async () => {
        manager.insert.mockRejectedValueOnce(makeUniqueViolation('public_id'));

        const result = await service.create(USER_ID, makeDto());

        expect(manager.insert).toHaveBeenCalledTimes(2);
        expect(insertedValues(1).public_id).toBe('public-id-1');
        expect(insertedValues(2).public_id).toBe('public-id-2');
        expect(insertedValues(2).id).toBe(insertedValues(1).id);
        expect(result.public_id).toBe('public-id-2');
        expect(statements()).toEqual([
          'SAVEPOINT public_id_attempt_1',
          'ROLLBACK TO SAVEPOINT public_id_attempt_1',
          'SAVEPOINT public_id_attempt_2',
          'RELEASE SAVEPOINT public_id_attempt_2',
        ]);
        expect(storageService.createMultipartUpload).toHaveBeenCalledTimes(1);
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
      });

      it('should give up after the maximum number of tries and abort the upload', async () => {
        const collision = makeUniqueViolation('public_id');
        manager.insert.mockRejectedValue(collision);

        await expect(service.create(USER_ID, makeDto())).rejects.toBe(
          collision,
        );

        expect(manager.insert).toHaveBeenCalledTimes(MAX_PUBLIC_ID_ATTEMPTS);
        expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
        expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
          `${insertedValues().id}/original`,
          UPLOAD_ID,
        );
      });
    });

    describe('compensation', () => {
      it('should abort the upload without retrying when the insert fails for another reason', async () => {
        const databaseDown = new Error('connection terminated');
        manager.insert.mockRejectedValue(databaseDown);

        await expect(service.create(USER_ID, makeDto())).rejects.toBe(
          databaseDown,
        );

        expect(manager.insert).toHaveBeenCalledTimes(1);
        expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
          `${insertedValues().id}/original`,
          UPLOAD_ID,
        );
      });

      it('should not retry a unique violation on another column', async () => {
        const otherViolation = makeUniqueViolation('id');
        manager.insert.mockRejectedValue(otherViolation);

        await expect(service.create(USER_ID, makeDto())).rejects.toBe(
          otherViolation,
        );

        expect(manager.insert).toHaveBeenCalledTimes(1);
        expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
      });

      it('should still report the insert failure when aborting the upload also fails', async () => {
        const databaseDown = new Error('connection terminated');
        manager.insert.mockRejectedValue(databaseDown);
        storageService.abortMultipartUpload.mockRejectedValue(
          new Error('storage is down'),
        );
        const logged = jest
          .spyOn(service['logger'], 'error')
          .mockImplementation(() => undefined);

        await expect(service.create(USER_ID, makeDto())).rejects.toBe(
          databaseDown,
        );

        expect(logged).toHaveBeenCalledTimes(1);
      });
    });
  });
});
