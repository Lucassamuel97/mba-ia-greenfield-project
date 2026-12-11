import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus, type Video } from '../entities/video.entity';

/**
 * The video as the API shows it. It is identified by `public_id`; the
 * internal id and the channel id never leave the API.
 */
export class VideoResponseDto {
  @ApiProperty({
    description: 'Identifier used in URLs: 11 URL-safe characters',
    example: 'dQw4w9WgXcQ',
  })
  public_id: string;

  @ApiProperty({ example: 'Minha Aula' })
  title: string;

  @ApiProperty({ example: 'Minha Aula.mp4' })
  original_filename: string;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({
    description:
      'Declared size while the video is a draft; size of the stored file once the upload is completed',
    example: 150000000,
  })
  size_bytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 93.4 })
  duration_seconds: number | null;

  @ApiProperty({ type: 'integer', nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: 'integer', nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  video_codec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'mov,mp4,m4a' })
  container_format: string | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'Bits per second',
    example: 2500000,
  })
  bitrate: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Frames per second',
    example: 29.97,
  })
  frame_rate: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Public, stable URL of the thumbnail; null until processing finishes',
  })
  thumbnail_url: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Why processing failed (`INVALID_MEDIA` or `PROCESSING_FAILED`); set only when `status` is `error`',
  })
  failure_reason: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: Date;

  static fromVideo(
    video: Video,
    thumbnailUrl: string | null,
  ): VideoResponseDto {
    const dto = new VideoResponseDto();
    dto.public_id = video.public_id;
    dto.title = video.title;
    dto.original_filename = video.original_filename;
    dto.content_type = video.content_type;
    dto.status = video.status;
    dto.size_bytes = video.size_bytes ?? video.declared_size_bytes;
    dto.duration_seconds = video.duration_seconds;
    dto.width = video.width;
    dto.height = video.height;
    dto.video_codec = video.video_codec;
    dto.audio_codec = video.audio_codec;
    dto.container_format = video.container_format;
    dto.bitrate = video.bitrate;
    dto.frame_rate = video.frame_rate;
    dto.thumbnail_url = thumbnailUrl;
    dto.failure_reason = video.failure_reason;
    dto.created_at = video.created_at;
    dto.updated_at = video.updated_at;
    return dto;
  }
}

/** How the client must split the file to upload it. */
export class VideoUploadPlanDto {
  @ApiProperty({
    description: 'Size of every part; only the last one may be smaller',
    example: 67108864,
  })
  part_size_bytes: number;

  @ApiProperty({ description: 'Number of parts expected', example: 3 })
  part_count: number;
}

/** The video just created, plus the plan of its upload. */
export class CreateVideoResponseDto extends VideoResponseDto {
  @ApiProperty({ type: VideoUploadPlanDto })
  upload: VideoUploadPlanDto;

  static fromVideoAndPlan(
    video: Video,
    thumbnailUrl: string | null,
    upload: VideoUploadPlanDto,
  ): CreateVideoResponseDto {
    const dto = new CreateVideoResponseDto();
    Object.assign(dto, VideoResponseDto.fromVideo(video, thumbnailUrl));
    dto.upload = upload;
    return dto;
  }
}
