import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import {
  InvalidUploadPartsException,
  UnsupportedVideoTypeException,
  UploadNotInProgressException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingProducer } from './processing/video-processing.producer';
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
    presignUploadPart: jest.fn(),
    listParts: jest.fn(),
    completeMultipartUpload: jest.fn(),
    getObjectSize: jest.fn(),
    objectExists: jest.fn(),
    presignDownload: jest.fn(),
  };
  const videoProcessingProducer = { enqueue: jest.fn() };
  /** The query that looks a video up by public id and owner. */
  const ownedVideoQuery = {
    innerJoin: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    getOne: jest.fn(),
  };
  const videoRepository = {
    createQueryBuilder: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findOne: jest.fn(),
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
    videoRepository.createQueryBuilder.mockReturnValue(ownedVideoQuery);
    ownedVideoQuery.innerJoin.mockReturnThis();
    ownedVideoQuery.where.mockReturnThis();
    ownedVideoQuery.andWhere.mockReturnThis();
    ownedVideoQuery.getOne.mockResolvedValue(null);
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
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: StorageService, useValue: storageService },
        { provide: ChannelsService, useValue: channelsService },
        {
          provide: VideoProcessingProducer,
          useValue: videoProcessingProducer,
        },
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

  describe('upload parts', () => {
    const PUBLIC_ID = 'abcDEF12345';
    const VIDEO_ID = 'video-id';
    const EXPIRES_AT = new Date('2026-12-11T13:00:00.000Z');

    /** A draft of three parts that the owner query finds. */
    function givenOwnedVideo(overrides: Partial<Video> = {}): Video {
      const video = Object.assign(new Video(), {
        id: VIDEO_ID,
        public_id: PUBLIC_ID,
        status: VideoStatus.DRAFT,
        upload_id: UPLOAD_ID,
        declared_size_bytes: 150_000_000,
        ...overrides,
      });
      ownedVideoQuery.getOne.mockResolvedValue(video);
      return video;
    }

    beforeEach(() => {
      storageService.presignUploadPart.mockImplementation(
        (key: string, uploadId: string, partNumber: number) =>
          Promise.resolve({
            url: `http://storage.public/${key}?uploadId=${uploadId}&partNumber=${partNumber}`,
            expiresAt: EXPIRES_AT,
          }),
      );
      storageService.listParts.mockResolvedValue([]);
    });

    describe('signUploadParts', () => {
      it('should sign one URL per requested part, in the order requested', async () => {
        givenOwnedVideo();

        const result = await service.signUploadParts(
          USER_ID,
          PUBLIC_ID,
          [3, 1],
        );

        expect(result).toEqual({
          parts: [
            {
              part_number: 3,
              url: `http://storage.public/${VIDEO_ID}/original?uploadId=${UPLOAD_ID}&partNumber=3`,
            },
            {
              part_number: 1,
              url: `http://storage.public/${VIDEO_ID}/original?uploadId=${UPLOAD_ID}&partNumber=1`,
            },
          ],
          expires_at: EXPIRES_AT,
        });
        expect(storageService.presignUploadPart).toHaveBeenCalledTimes(2);
      });

      it('should report the earliest expiration when the URLs expire at different instants', async () => {
        givenOwnedVideo();
        const earlier = new Date('2026-12-11T13:00:00.000Z');
        const later = new Date('2026-12-11T13:00:01.000Z');
        storageService.presignUploadPart
          .mockResolvedValueOnce({
            url: 'http://storage.public/1',
            expiresAt: later,
          })
          .mockResolvedValueOnce({
            url: 'http://storage.public/2',
            expiresAt: earlier,
          });

        const result = await service.signUploadParts(
          USER_ID,
          PUBLIC_ID,
          [1, 2],
        );

        expect(result.expires_at).toEqual(earlier);
      });

      it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
        'should refuse a video in status %s without signing anything',
        async (status) => {
          givenOwnedVideo({ status, upload_id: null });

          await expect(
            service.signUploadParts(USER_ID, PUBLIC_ID, [1]),
          ).rejects.toBeInstanceOf(UploadNotInProgressException);

          expect(storageService.presignUploadPart).not.toHaveBeenCalled();
        },
      );

      it('should accept the last part of the video', async () => {
        givenOwnedVideo();

        const result = await service.signUploadParts(USER_ID, PUBLIC_ID, [3]);

        expect(result.parts).toHaveLength(1);
        expect(result.parts[0].part_number).toBe(3);
      });

      it.each([
        ['one past the last part', [4]],
        ['zero', [0]],
        ['a negative number', [-1]],
        ['a valid number next to an invalid one', [1, 4]],
      ])(
        'should refuse %s without signing anything',
        async (_case, partNumbers) => {
          givenOwnedVideo();

          await expect(
            service.signUploadParts(USER_ID, PUBLIC_ID, partNumbers),
          ).rejects.toBeInstanceOf(InvalidUploadPartsException);

          expect(storageService.presignUploadPart).not.toHaveBeenCalled();
        },
      );

      it('should count the parts from the declared size', async () => {
        givenOwnedVideo({ declared_size_bytes: PART_SIZE_BYTES + 1 });

        await expect(
          service.signUploadParts(USER_ID, PUBLIC_ID, [2]),
        ).resolves.toBeDefined();
        await expect(
          service.signUploadParts(USER_ID, PUBLIC_ID, [3]),
        ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      });

      it('should report a video the user does not own as not found', async () => {
        await expect(
          service.signUploadParts(USER_ID, PUBLIC_ID, [1]),
        ).rejects.toBeInstanceOf(VideoNotFoundException);

        expect(storageService.presignUploadPart).not.toHaveBeenCalled();
      });
    });

    describe('listUploadedParts', () => {
      it('should return the stored parts with the upload plan', async () => {
        givenOwnedVideo();
        storageService.listParts.mockResolvedValue([
          { partNumber: 1, sizeBytes: PART_SIZE_BYTES, etag: '"etag-1"' },
          { partNumber: 2, sizeBytes: PART_SIZE_BYTES, etag: '"etag-2"' },
        ]);

        const result = await service.listUploadedParts(USER_ID, PUBLIC_ID);

        expect(result).toEqual({
          part_size_bytes: PART_SIZE_BYTES,
          part_count: 3,
          parts: [
            { part_number: 1, size_bytes: PART_SIZE_BYTES, etag: '"etag-1"' },
            { part_number: 2, size_bytes: PART_SIZE_BYTES, etag: '"etag-2"' },
          ],
        });
        expect(storageService.listParts).toHaveBeenCalledWith(
          `${VIDEO_ID}/original`,
          UPLOAD_ID,
        );
      });

      it('should return an empty list when no part was sent yet', async () => {
        givenOwnedVideo();

        const result = await service.listUploadedParts(USER_ID, PUBLIC_ID);

        expect(result.parts).toEqual([]);
      });

      it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
        'should refuse a video in status %s without asking the storage',
        async (status) => {
          givenOwnedVideo({ status, upload_id: null });

          await expect(
            service.listUploadedParts(USER_ID, PUBLIC_ID),
          ).rejects.toBeInstanceOf(UploadNotInProgressException);

          expect(storageService.listParts).not.toHaveBeenCalled();
        },
      );

      it('should report the upload as not in progress when the storage no longer has it', async () => {
        givenOwnedVideo();
        storageService.listParts.mockRejectedValue(
          new StorageUploadNotFoundError(),
        );

        await expect(
          service.listUploadedParts(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(UploadNotInProgressException);
      });

      it('should let any other storage failure through unchanged', async () => {
        givenOwnedVideo();
        const storageDown = new Error('storage is down');
        storageService.listParts.mockRejectedValue(storageDown);

        await expect(
          service.listUploadedParts(USER_ID, PUBLIC_ID),
        ).rejects.toBe(storageDown);
      });

      it('should report a video the user does not own as not found', async () => {
        await expect(
          service.listUploadedParts(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotFoundException);

        expect(storageService.listParts).not.toHaveBeenCalled();
      });
    });
  });

  describe('completeUpload', () => {
    const PUBLIC_ID = 'abcDEF12345';
    const VIDEO_ID = 'video-id';
    const KEY = `${VIDEO_ID}/original`;
    const PARTS = [
      { part_number: 1, etag: '"etag-1"' },
      { part_number: 2, etag: '"etag-2"' },
    ];
    const STORED_PARTS = [
      { partNumber: 1, sizeBytes: 1000, etag: '"etag-1"' },
      { partNumber: 2, sizeBytes: 500, etag: '"etag-2"' },
    ];

    function makeVideo(overrides: Partial<Video> = {}): Video {
      return Object.assign(new Video(), {
        id: VIDEO_ID,
        public_id: PUBLIC_ID,
        status: VideoStatus.DRAFT,
        upload_id: UPLOAD_ID,
        declared_size_bytes: 1500,
        size_bytes: null,
        thumbnail_key: null,
        ...overrides,
      });
    }

    /** What the owner query finds when the request arrives. */
    function givenOwnedVideo(overrides: Partial<Video> = {}): Video {
      const video = makeVideo(overrides);
      ownedVideoQuery.getOne.mockResolvedValue(video);
      return video;
    }

    /** What the database holds when the service reads the video again. */
    function givenReloadedVideo(overrides: Partial<Video> = {}): Video {
      const video = makeVideo({
        status: VideoStatus.PROCESSING,
        upload_id: null,
        size_bytes: 1500,
        ...overrides,
      });
      videoRepository.findOne.mockResolvedValue(video);
      return video;
    }

    const callOrder = (mock: jest.Mock): number =>
      mock.mock.invocationCallOrder[0];

    beforeEach(() => {
      storageService.listParts.mockResolvedValue(STORED_PARTS);
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.getObjectSize.mockResolvedValue(1500);
      videoRepository.update.mockResolvedValue({ affected: 1 });
      videoRepository.delete.mockResolvedValue({ affected: 1 });
    });

    describe('draft', () => {
      it('should assemble the object, save the real size and the new status, and only then publish the job', async () => {
        givenOwnedVideo();
        givenReloadedVideo();

        const result = await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
          KEY,
          UPLOAD_ID,
          [
            { partNumber: 1, etag: '"etag-1"' },
            { partNumber: 2, etag: '"etag-2"' },
          ],
        );
        expect(storageService.getObjectSize).toHaveBeenCalledWith(KEY);
        expect(videoRepository.update).toHaveBeenCalledWith(
          { id: VIDEO_ID, status: VideoStatus.DRAFT },
          {
            status: VideoStatus.PROCESSING,
            size_bytes: 1500,
            upload_id: null,
          },
        );
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledTimes(1);
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith(VIDEO_ID);
        expect(callOrder(storageService.completeMultipartUpload)).toBeLessThan(
          callOrder(videoRepository.update),
        );
        expect(callOrder(videoRepository.update)).toBeLessThan(
          callOrder(videoProcessingProducer.enqueue),
        );
        expect(result.status).toBe(VideoStatus.PROCESSING);
        expect(result.size_bytes).toBe(1500);
        expect(result).not.toHaveProperty('upload');
      });

      it('should save the size read from the stored object, not the declared one', async () => {
        givenOwnedVideo({ declared_size_bytes: 9999 });
        givenReloadedVideo({ size_bytes: 1500 });

        const result = await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(videoRepository.update).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ size_bytes: 1500 }),
        );
        expect(result.size_bytes).toBe(1500);
      });

      it('should accept stored parts that add up to exactly the limit', async () => {
        givenOwnedVideo();
        givenReloadedVideo();
        storageService.listParts.mockResolvedValue([
          { partNumber: 1, sizeBytes: MAX_SIZE_BYTES, etag: '"etag-1"' },
        ]);

        await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(storageService.completeMultipartUpload).toHaveBeenCalledTimes(1);
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
      });

      it('should abort the upload and delete the draft when the stored parts exceed the limit', async () => {
        givenOwnedVideo();
        storageService.listParts.mockResolvedValue([
          { partNumber: 1, sizeBytes: MAX_SIZE_BYTES, etag: '"etag-1"' },
          { partNumber: 2, sizeBytes: 1, etag: '"etag-2"' },
        ]);

        await expect(
          service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
        ).rejects.toBeInstanceOf(VideoTooLargeException);

        expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
          KEY,
          UPLOAD_ID,
        );
        expect(videoRepository.delete).toHaveBeenCalledWith({
          id: VIDEO_ID,
          status: VideoStatus.DRAFT,
        });
        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should keep the draft when the storage rejects the list of parts', async () => {
        givenOwnedVideo();
        storageService.completeMultipartUpload.mockRejectedValue(
          new StorageInvalidPartsError(),
        );

        await expect(
          service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
        ).rejects.toBeInstanceOf(InvalidUploadPartsException);

        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoRepository.delete).not.toHaveBeenCalled();
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should let an unexpected storage failure through without changing the video', async () => {
        givenOwnedVideo();
        const storageDown = new Error('storage is down');
        storageService.completeMultipartUpload.mockRejectedValue(storageDown);

        await expect(
          service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
        ).rejects.toBe(storageDown);

        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should fail the request when the job cannot be published, leaving the video in processing for a retry', async () => {
        givenOwnedVideo();
        givenReloadedVideo();
        const queueDown = new Error('queue is down');
        videoProcessingProducer.enqueue.mockRejectedValue(queueDown);

        await expect(
          service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
        ).rejects.toBe(queueDown);

        expect(videoRepository.update).toHaveBeenCalledTimes(1);
      });
    });

    describe('repeated call', () => {
      it('should publish the job again and return the current state while the video is in processing', async () => {
        givenOwnedVideo({
          status: VideoStatus.PROCESSING,
          upload_id: null,
          size_bytes: 1500,
        });

        const result = await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(result.status).toBe(VideoStatus.PROCESSING);
        expect(result.size_bytes).toBe(1500);
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith(VIDEO_ID);
        expect(storageService.listParts).not.toHaveBeenCalled();
        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
        expect(videoRepository.update).not.toHaveBeenCalled();
      });

      it.each([
        [VideoStatus.READY, null],
        [VideoStatus.ERROR, 'INVALID_MEDIA'],
      ])(
        'should only return the current state of a video in status %s',
        async (status, failureReason) => {
          givenOwnedVideo({
            status,
            upload_id: null,
            size_bytes: 1500,
            failure_reason: failureReason,
          });

          const result = await service.completeUpload(
            USER_ID,
            PUBLIC_ID,
            PARTS,
          );

          expect(result.status).toBe(status);
          expect(result.failure_reason).toBe(failureReason);
          expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
          expect(storageService.listParts).not.toHaveBeenCalled();
          expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
          expect(videoRepository.update).not.toHaveBeenCalled();
        },
      );
    });

    describe('upload that no longer exists in storage', () => {
      it('should publish the job when another request already moved the video to processing', async () => {
        givenOwnedVideo();
        givenReloadedVideo({ status: VideoStatus.PROCESSING });
        storageService.completeMultipartUpload.mockRejectedValue(
          new StorageUploadNotFoundError(),
        );

        const result = await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(result.status).toBe(VideoStatus.PROCESSING);
        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith(VIDEO_ID);
      });

      it('should only return the state when the video is already ready', async () => {
        givenOwnedVideo();
        givenReloadedVideo({ status: VideoStatus.READY });
        storageService.listParts.mockRejectedValue(
          new StorageUploadNotFoundError(),
        );

        const result = await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(result.status).toBe(VideoStatus.READY);
        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should finish the move when the object was assembled but the status was never saved', async () => {
        givenOwnedVideo();
        videoRepository.findOne
          .mockResolvedValueOnce(makeVideo())
          .mockResolvedValueOnce(
            makeVideo({
              status: VideoStatus.PROCESSING,
              upload_id: null,
              size_bytes: 1500,
            }),
          );
        storageService.listParts.mockRejectedValue(
          new StorageUploadNotFoundError(),
        );
        storageService.objectExists.mockResolvedValue(true);

        const result = await service.completeUpload(USER_ID, PUBLIC_ID, PARTS);

        expect(storageService.objectExists).toHaveBeenCalledWith(KEY);
        expect(videoRepository.update).toHaveBeenCalledWith(
          { id: VIDEO_ID, status: VideoStatus.DRAFT },
          {
            status: VideoStatus.PROCESSING,
            size_bytes: 1500,
            upload_id: null,
          },
        );
        expect(result.status).toBe(VideoStatus.PROCESSING);
        expect(videoProcessingProducer.enqueue).toHaveBeenCalledWith(VIDEO_ID);
      });

      it('should refuse the parts when the draft has neither upload nor object', async () => {
        givenOwnedVideo();
        videoRepository.findOne.mockResolvedValue(makeVideo());
        storageService.listParts.mockRejectedValue(
          new StorageUploadNotFoundError(),
        );
        storageService.objectExists.mockResolvedValue(false);

        await expect(
          service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
        ).rejects.toBeInstanceOf(InvalidUploadPartsException);

        expect(videoRepository.update).not.toHaveBeenCalled();
        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });

      it('should report the video as not found when it was deleted in the meantime', async () => {
        givenOwnedVideo();
        videoRepository.findOne.mockResolvedValue(null);
        storageService.listParts.mockRejectedValue(
          new StorageUploadNotFoundError(),
        );

        await expect(
          service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
        ).rejects.toBeInstanceOf(VideoNotFoundException);

        expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
      });
    });

    it('should report a video the user does not own as not found', async () => {
      await expect(
        service.completeUpload(USER_ID, PUBLIC_ID, PARTS),
      ).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(storageService.listParts).not.toHaveBeenCalled();
      expect(videoProcessingProducer.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('abortUpload', () => {
    const PUBLIC_ID = 'abcDEF12345';
    const VIDEO_ID = 'video-id';

    function givenOwnedVideo(overrides: Partial<Video> = {}): Video {
      const video = Object.assign(new Video(), {
        id: VIDEO_ID,
        public_id: PUBLIC_ID,
        status: VideoStatus.DRAFT,
        upload_id: UPLOAD_ID,
        ...overrides,
      });
      ownedVideoQuery.getOne.mockResolvedValue(video);
      return video;
    }

    beforeEach(() => {
      storageService.abortMultipartUpload.mockResolvedValue(undefined);
      videoRepository.delete.mockResolvedValue({ affected: 1 });
    });

    it('should abort the upload in storage and then delete the draft', async () => {
      givenOwnedVideo();

      await service.abortUpload(USER_ID, PUBLIC_ID);

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        `${VIDEO_ID}/original`,
        UPLOAD_ID,
      );
      expect(videoRepository.delete).toHaveBeenCalledWith({
        id: VIDEO_ID,
        status: VideoStatus.DRAFT,
      });
      expect(
        storageService.abortMultipartUpload.mock.invocationCallOrder[0],
      ).toBeLessThan(videoRepository.delete.mock.invocationCallOrder[0]);
    });

    it('should still delete the draft when the storage no longer has the upload', async () => {
      givenOwnedVideo();
      storageService.abortMultipartUpload.mockRejectedValue(
        new StorageUploadNotFoundError(),
      );

      await expect(
        service.abortUpload(USER_ID, PUBLIC_ID),
      ).resolves.toBeUndefined();

      expect(videoRepository.delete).toHaveBeenCalledWith({
        id: VIDEO_ID,
        status: VideoStatus.DRAFT,
      });
    });

    it('should keep the draft when the storage fails for another reason', async () => {
      givenOwnedVideo();
      const storageDown = new Error('storage is down');
      storageService.abortMultipartUpload.mockRejectedValue(storageDown);

      await expect(service.abortUpload(USER_ID, PUBLIC_ID)).rejects.toBe(
        storageDown,
      );

      expect(videoRepository.delete).not.toHaveBeenCalled();
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should refuse a video in status %s without touching storage or database',
      async (status) => {
        givenOwnedVideo({ status, upload_id: null });

        await expect(
          service.abortUpload(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(UploadNotInProgressException);

        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
        expect(videoRepository.delete).not.toHaveBeenCalled();
      },
    );

    it('should report the upload as not in progress when the video left the draft status meanwhile', async () => {
      givenOwnedVideo();
      videoRepository.delete.mockResolvedValue({ affected: 0 });

      await expect(
        service.abortUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);
    });

    it('should report a video the user does not own as not found', async () => {
      await expect(
        service.abortUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
      expect(videoRepository.delete).not.toHaveBeenCalled();
    });
  });

  describe('getPlaybackUrl and getDownloadUrl', () => {
    const PUBLIC_ID = 'abcDEF12345';
    const VIDEO_ID = 'video-id';
    const EXPIRES_AT = new Date('2026-12-11T12:15:00.000Z');
    const SIGNED_URL = 'https://storage.example/video-id/original?signature';

    function givenOwnedVideo(overrides: Partial<Video> = {}): Video {
      const video = Object.assign(new Video(), {
        id: VIDEO_ID,
        public_id: PUBLIC_ID,
        status: VideoStatus.READY,
        original_filename: 'Minha Aula.mp4',
        ...overrides,
      });
      ownedVideoQuery.getOne.mockResolvedValue(video);
      return video;
    }

    beforeEach(() => {
      storageService.presignDownload.mockResolvedValue({
        url: SIGNED_URL,
        expiresAt: EXPIRES_AT,
      });
    });

    it('should sign the playback URL of a ready video for the client, without a download name', async () => {
      givenOwnedVideo();

      const result = await service.getPlaybackUrl(USER_ID, PUBLIC_ID);

      expect(result).toEqual({ url: SIGNED_URL, expires_at: EXPIRES_AT });
      expect(storageService.presignDownload).toHaveBeenCalledTimes(1);
      expect(storageService.presignDownload).toHaveBeenCalledWith(
        `${VIDEO_ID}/original`,
        { audience: 'client' },
      );
    });

    it('should sign the download URL of a ready video with its original file name', async () => {
      givenOwnedVideo();

      const result = await service.getDownloadUrl(USER_ID, PUBLIC_ID);

      expect(result).toEqual({ url: SIGNED_URL, expires_at: EXPIRES_AT });
      expect(storageService.presignDownload).toHaveBeenCalledWith(
        `${VIDEO_ID}/original`,
        { audience: 'client', filename: 'Minha Aula.mp4' },
      );
    });

    describe.each([
      VideoStatus.DRAFT,
      VideoStatus.PROCESSING,
      VideoStatus.ERROR,
    ])('for a video in status %s', (status) => {
      it('should refuse the playback URL without signing anything', async () => {
        givenOwnedVideo({ status });

        await expect(
          service.getPlaybackUrl(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReadyException);

        expect(storageService.presignDownload).not.toHaveBeenCalled();
      });

      it('should refuse the download URL without signing anything', async () => {
        givenOwnedVideo({ status });

        await expect(
          service.getDownloadUrl(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(VideoNotReadyException);

        expect(storageService.presignDownload).not.toHaveBeenCalled();
      });
    });

    it('should report a video the user does not own as not found, in both', async () => {
      await expect(
        service.getPlaybackUrl(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.getDownloadUrl(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(storageService.presignDownload).not.toHaveBeenCalled();
    });
  });
});
