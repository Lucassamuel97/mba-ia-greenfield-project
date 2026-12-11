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
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { originalObjectKey } from '../storage/storage.constants';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from '../storage/storage.errors';
import { StorageService, type StoragePart } from '../storage/storage.service';
import type { CompletedPartDto } from './dto/complete-upload.dto';
import type { CreateVideoDto } from './dto/create-video.dto';
import type { MediaUrlResponseDto } from './dto/media-url-response.dto';
import type { UploadPartUrlsResponseDto } from './dto/upload-part-urls-response.dto';
import type { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import {
  CreateVideoResponseDto,
  VideoResponseDto,
  type VideoUploadPlanDto,
} from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingProducer } from './processing/video-processing.producer';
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

function isDraft(video: Video): video is DraftVideo {
  return video.status === VideoStatus.DRAFT && video.upload_id !== null;
}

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
    private readonly videoProcessingProducer: VideoProcessingProducer,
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
    const parts = await this.listStoredParts(video);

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
   * Finishes the upload of a draft: assembles the parts into the final
   * object, records its real size, moves the video to `processing` and
   * publishes the processing job.
   *
   * It is safe to repeat. A video that already left the draft status is
   * returned as it is, and while it is in `processing` the job is published
   * again, which changes nothing when the job already exists.
   */
  async completeUpload(
    userId: string,
    publicId: string,
    parts: CompletedPartDto[],
  ): Promise<VideoResponseDto> {
    const owned = await this.findOwnedByPublicId(userId, publicId);
    const video = isDraft(owned)
      ? await this.finishDraftUpload(owned, parts)
      : owned;

    if (video.status === VideoStatus.PROCESSING) {
      // Published only after the status is saved: if this fails, the client
      // repeats the request and lands here again.
      await this.videoProcessingProducer.enqueue(video.id);
    }
    return VideoResponseDto.fromVideo(video, this.thumbnailUrl(video));
  }

  /**
   * Cancels the upload of a draft: discards the parts already stored and
   * deletes the draft.
   */
  async abortUpload(userId: string, publicId: string): Promise<void> {
    const video = await this.findOwnedDraft(userId, publicId);

    try {
      await this.storageService.abortMultipartUpload(
        originalObjectKey(video.id),
        video.upload_id,
      );
    } catch (error) {
      // An upload the storage no longer has leaves nothing to discard.
      if (!(error instanceof StorageUploadNotFoundError)) {
        throw error;
      }
    }

    const { affected } = await this.videoRepository.delete({
      id: video.id,
      status: VideoStatus.DRAFT,
    });
    if (!affected) {
      // The video left the draft status while this request was running.
      throw new UploadNotInProgressException();
    }
  }

  /**
   * A short-lived URL that plays a processed video straight from storage.
   * The storage server answers `Range` requests, so a player can seek
   * without downloading the whole file.
   */
  async getPlaybackUrl(
    userId: string,
    publicId: string,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findOwnedReady(userId, publicId);
    return this.signMediaUrl(video);
  }

  /**
   * A short-lived URL that downloads a processed video: the same file as
   * the playback URL, served to be saved under its original name.
   */
  async getDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findOwnedReady(userId, publicId);
    return this.signMediaUrl(video, video.original_filename);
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

  /**
   * The parts the storage holds for the upload of a draft. The storage
   * discards uploads left unfinished for too long; a draft whose upload is
   * gone has nothing to resume, so it is reported as not in progress.
   */
  private async listStoredParts(video: DraftVideo): Promise<StoragePart[]> {
    try {
      return await this.storageService.listParts(
        originalObjectKey(video.id),
        video.upload_id,
      );
    } catch (error) {
      if (error instanceof StorageUploadNotFoundError) {
        throw new UploadNotInProgressException();
      }
      throw error;
    }
  }

  /** The owned video, as long as it has been processed. */
  private async findOwnedReady(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  /** Signs a URL the client uses to read the original file of a video. */
  private async signMediaUrl(
    video: Video,
    downloadFilename?: string,
  ): Promise<MediaUrlResponseDto> {
    const { url, expiresAt } = await this.storageService.presignDownload(
      originalObjectKey(video.id),
      {
        audience: 'client',
        ...(downloadFilename !== undefined && { filename: downloadFilename }),
      },
    );
    return { url, expires_at: expiresAt };
  }

  /** The owned video, as long as its upload is still in progress. */
  private async findOwnedDraft(
    userId: string,
    publicId: string,
  ): Promise<DraftVideo> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (!isDraft(video)) {
      throw new UploadNotInProgressException();
    }
    return video;
  }

  /**
   * Takes a draft out of the draft status and returns the video as the
   * database holds it afterwards.
   */
  private async finishDraftUpload(
    video: DraftVideo,
    parts: CompletedPartDto[],
  ): Promise<Video> {
    const key = originalObjectKey(video.id);

    const assembled = await this.assembleObject(video, key, parts);
    if (!assembled) {
      // The upload no longer exists in storage. Another request may have
      // finished or cancelled it in the meantime, so look at the video again.
      const current = await this.reloadVideo(video.id);
      if (current.status !== VideoStatus.DRAFT) {
        return current;
      }
      // Still a draft: either an earlier request assembled the object and
      // stopped before saving the new status, or the upload was discarded.
      if (!(await this.storageService.objectExists(key))) {
        throw new InvalidUploadPartsException();
      }
    }

    const sizeBytes = await this.storageService.getObjectSize(key);
    // Conditional on the status, so two requests cannot both make the move.
    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      {
        status: VideoStatus.PROCESSING,
        size_bytes: sizeBytes,
        upload_id: null,
      },
    );
    return this.reloadVideo(video.id);
  }

  /**
   * Checks the real size of what was uploaded and assembles the parts into
   * the final object. Returns `false` when the storage server reports that
   * the multipart upload does not exist anymore.
   */
  private async assembleObject(
    video: DraftVideo,
    key: string,
    parts: CompletedPartDto[],
  ): Promise<boolean> {
    try {
      const stored = await this.storageService.listParts(key, video.upload_id);
      const storedBytes = stored.reduce(
        (total, part) => total + part.sizeBytes,
        0,
      );
      if (storedBytes > this.config.maxSizeBytes) {
        await this.storageService.abortMultipartUpload(key, video.upload_id);
        await this.videoRepository.delete({
          id: video.id,
          status: VideoStatus.DRAFT,
        });
        throw new VideoTooLargeException();
      }

      await this.storageService.completeMultipartUpload(
        key,
        video.upload_id,
        parts.map((part) => ({
          partNumber: part.part_number,
          etag: part.etag,
        })),
      );
      return true;
    } catch (error) {
      if (error instanceof StorageUploadNotFoundError) {
        return false;
      }
      if (error instanceof StorageInvalidPartsError) {
        throw new InvalidUploadPartsException();
      }
      throw error;
    }
  }

  private async reloadVideo(videoId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
    });
    if (!video) {
      // Deleted in the meantime, for example by a cancelled upload.
      throw new VideoNotFoundException();
    }
    return video;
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
