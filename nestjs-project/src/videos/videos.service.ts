import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidUploadPartsException,
  UnsupportedVideoTypeException,
  UploadNotInProgressException,
  VideoNotFoundException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { originalObjectKey } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import type { UploadPartUrlsResponseDto } from './dto/upload-part-urls-response.dto';
import type { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import {
  CreateVideoResponseDto,
  VideoResponseDto,
  type VideoUploadPlanDto,
} from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  ALLOWED_VIDEO_CONTENT_TYPES,
  MAX_PUBLIC_ID_ATTEMPTS,
} from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_COLUMN = 'public_id';

/** A draft: its upload is still in progress, so it has an upload id. */
type DraftVideo = Video & { upload_id: string };

type DraftValues = Pick<
  Video,
  | 'id'
  | 'channel_id'
  | 'title'
  | 'original_filename'
  | 'content_type'
  | 'declared_size_bytes'
  | 'upload_id'
>;

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  // TypeORM copies the pg driver error fields (code, detail) onto QueryFailedError
  const { code, detail } = error as QueryFailedError & {
    code?: unknown;
    detail?: unknown;
  };
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes(PUBLIC_ID_COLUMN)
  );
}

/** The file name without its extension; the whole name when it has none. */
function titleFromFilename(filename: string): string {
  const lastDot = filename.lastIndexOf('.');
  return lastDot > 0 ? filename.slice(0, lastDot) : filename;
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly channelsService: ChannelsService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Creates the draft of a video in the user's channel and starts its
   * multipart upload. The file itself never passes through the API.
   */
  async create(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    if (
      !(ALLOWED_VIDEO_CONTENT_TYPES as readonly string[]).includes(
        dto.content_type,
      )
    ) {
      throw new UnsupportedVideoTypeException();
    }
    if (dto.size_bytes > this.config.maxSizeBytes) {
      throw new VideoTooLargeException();
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Every user gets a channel at registration, so this is a broken invariant.
      throw new Error(`User ${userId} has no channel`);
    }

    // The id is chosen here because it names the object in storage, and the
    // upload has to exist before the row that points to it.
    const id = randomUUID();
    const key = originalObjectKey(id);
    const uploadId = await this.storageService.createMultipartUpload(
      key,
      dto.content_type,
    );

    let video: Video;
    try {
      video = await this.insertDraft({
        id,
        channel_id: channel.id,
        title: titleFromFilename(dto.filename),
        original_filename: dto.filename,
        content_type: dto.content_type,
        declared_size_bytes: dto.size_bytes,
        upload_id: uploadId,
      });
    } catch (error) {
      await this.abortOrphanUpload(key, uploadId);
      throw error;
    }

    return CreateVideoResponseDto.fromVideoAndPlan(
      video,
      this.thumbnailUrl(video),
      this.uploadPlan(dto.size_bytes),
    );
  }

  /** The current state of a video, for its owner. */
  async getVideo(userId: string, publicId: string): Promise<VideoResponseDto> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    return VideoResponseDto.fromVideo(video, this.thumbnailUrl(video));
  }

  /**
   * Signs the URLs the client uses to send the given parts straight to the
   * storage server. All URLs are valid until `expires_at`.
   */
  async signUploadParts(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<UploadPartUrlsResponseDto> {
    const video = await this.findOwnedDraft(userId, publicId);
    const partCount = this.partCount(video.declared_size_bytes);
    if (partNumbers.some((number) => number < 1 || number > partCount)) {
      throw new InvalidUploadPartsException();
    }

    const key = originalObjectKey(video.id);
    const signed = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        ...(await this.storageService.presignUploadPart(
          key,
          video.upload_id,
          partNumber,
        )),
      })),
    );

    return {
      parts: signed.map(({ partNumber, url }) => ({
        part_number: partNumber,
        url,
      })),
      // Each URL is signed on its own; the first to expire bounds them all.
      expires_at: new Date(
        Math.min(...signed.map(({ expiresAt }) => expiresAt.getTime())),
      ),
    };
  }

  /**
   * The parts already stored in the upload of a draft, so that the client
   * can resume an interrupted upload.
   */
  async listUploadedParts(
    userId: string,
    publicId: string,
  ): Promise<UploadPartsResponseDto> {
    const video = await this.findOwnedDraft(userId, publicId);
    const parts = await this.storageService.listParts(
      originalObjectKey(video.id),
      video.upload_id,
    );

    return {
      ...this.uploadPlan(video.declared_size_bytes),
      parts: parts.map((part) => ({
        part_number: part.partNumber,
        size_bytes: part.sizeBytes,
        etag: part.etag,
      })),
    };
  }

  /**
   * Finds a video by its public id, as long as it belongs to the channel of
   * the given user. A video of another channel is reported exactly like one
   * that does not exist, so nobody learns that it exists.
   */
  async findOwnedByPublicId(userId: string, publicId: string): Promise<Video> {
    const video = await this.videoRepository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId })
      .getOne();
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  /** The owned video, as long as its upload is still in progress. */
  private async findOwnedDraft(
    userId: string,
    publicId: string,
  ): Promise<DraftVideo> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (video.status !== VideoStatus.DRAFT || video.upload_id === null) {
      throw new UploadNotInProgressException();
    }
    return video as DraftVideo;
  }

  /**
   * Inserts the draft with a new public id. When the id is already taken it
   * tries again with another one; each try runs inside a savepoint, because
   * PostgreSQL refuses further statements in a transaction after an error.
   */
  private async insertDraft(values: DraftValues): Promise<Video> {
    return this.dataSource.transaction(async (manager) => {
      for (let attempt = 1; ; attempt++) {
        const savepoint = `public_id_attempt_${attempt}`;
        await manager.query(`SAVEPOINT ${savepoint}`);
        try {
          await manager.insert(Video, {
            ...values,
            public_id: generatePublicId(),
            status: VideoStatus.DRAFT,
          });
          await manager.query(`RELEASE SAVEPOINT ${savepoint}`);
          break;
        } catch (error) {
          await manager.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          if (
            !isPublicIdCollision(error) ||
            attempt === MAX_PUBLIC_ID_ATTEMPTS
          ) {
            throw error;
          }
        }
      }
      // Read the row back so every column carries what the database stored.
      return manager.findOneOrFail(Video, { where: { id: values.id } });
    });
  }

  /**
   * Cancels the upload of a draft that could not be saved. A failure here is
   * only logged, so the caller still receives the error that caused it; the
   * storage server discards abandoned uploads by itself.
   */
  private async abortOrphanUpload(
    key: string,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (abortError) {
      this.logger.error(
        `Could not abort the multipart upload of ${key} after the draft failed to be saved`,
        abortError instanceof Error ? abortError.stack : String(abortError),
      );
    }
  }

  private uploadPlan(sizeBytes: number): VideoUploadPlanDto {
    return {
      part_size_bytes: this.config.uploadPartSizeBytes,
      part_count: this.partCount(sizeBytes),
    };
  }

  private partCount(sizeBytes: number): number {
    return Math.ceil(sizeBytes / this.config.uploadPartSizeBytes);
  }

  private thumbnailUrl(video: Video): string | null {
    return video.thumbnail_key
      ? this.storageService.thumbnailPublicUrl(video.thumbnail_key)
      : null;
  }
}
