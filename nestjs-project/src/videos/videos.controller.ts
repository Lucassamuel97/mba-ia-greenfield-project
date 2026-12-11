import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { MediaUrlResponseDto } from './dto/media-url-response.dto';
import { SignUploadPartsDto } from './dto/sign-upload-parts.dto';
import { UploadPartUrlsResponseDto } from './dto/upload-part-urls-response.dto';
import { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import {
  CreateVideoResponseDto,
  VideoResponseDto,
} from './dto/video-response.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Create a video draft and start its upload',
    description:
      "Creates the video as a draft in the authenticated user's channel and starts a multipart upload in storage. The response tells the client how to split the file; the parts are then sent straight to storage through signed URLs.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload started',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'Content type is not accepted (`UNSUPPORTED_VIDEO_TYPE`) or the size exceeds the limit (`VIDEO_TOO_LARGE`)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    return this.videosService.create(user.sub, dto);
  }

  @Get(':publicId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Returns the current state of a video to its owner: processing status, extracted metadata, thumbnail and failure reason. This is the endpoint to poll while the video is being processed.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 200,
    description: 'Current state of the video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getVideo(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideo(user.sub, publicId);
  }

  @Post(':publicId/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Sign the URLs of upload parts',
    description:
      'Signs one URL per requested part of a draft. The client sends the bytes of each part to its URL with `PUT`, straight to storage, and keeps the `ETag` header of each response to complete the upload.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 200,
    description: 'Signed URLs of the requested parts',
    type: UploadPartUrlsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not a draft, so no upload is in progress',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'A part number is outside 1 to `part_count`',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async signUploadParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: SignUploadPartsDto,
  ): Promise<UploadPartUrlsResponseDto> {
    return this.videosService.signUploadParts(
      user.sub,
      publicId,
      dto.part_numbers,
    );
  }

  @Get(':publicId/upload/parts')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List the uploaded parts',
    description:
      'Lists the parts of a draft already stored, with the size of each part and the number of parts expected, so that the client can resume an interrupted upload.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 200,
    description: 'Parts stored so far',
    type: UploadPartsResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'The video is not a draft, or the storage server no longer has its upload, so no upload is in progress',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async listUploadedParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadPartsResponseDto> {
    return this.videosService.listUploadedParts(user.sub, publicId);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the upload',
    description:
      'Assembles the uploaded parts into the final file, records its real size, moves the video to `processing` and queues its processing. Safe to repeat: once the video has left the draft status, the call returns its current state.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 200,
    description:
      'Current state of the video; `processing` right after the upload is completed',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'The storage server rejected the list of parts (`INVALID_UPLOAD_PARTS`), or the stored file exceeds the size limit (`VIDEO_TOO_LARGE`), in which case the upload is cancelled and the draft deleted',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<VideoResponseDto> {
    return this.videosService.completeUpload(user.sub, publicId, dto.parts);
  }

  @Delete(':publicId/upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Cancel the upload',
    description:
      'Cancels the upload in progress of a draft: the parts already sent are discarded from storage and the draft is deleted.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 204,
    description: 'Upload cancelled and draft deleted',
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not a draft, so no upload is in progress',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<void> {
    await this.videosService.abortUpload(user.sub, publicId);
  }

  @Get(':publicId/playback-url')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the playback URL',
    description:
      'Returns a short-lived signed URL that plays a processed video straight from the storage server. The response is JSON, not a redirect. The URL accepts `Range` requests, answered with `206 Partial Content`, so a player can stream and seek without downloading the whole file.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 200,
    description: 'Signed URL for playback',
    type: MediaUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video has not been processed, or its processing failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getPlaybackUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.getPlaybackUrl(user.sub, publicId);
  }

  @Get(':publicId/download-url')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the download URL',
    description:
      'Returns a short-lived signed URL that downloads a processed video from the storage server. It serves the same file as the playback URL, with a `Content-Disposition: attachment` header carrying the original file name.',
  })
  @ApiParam({
    name: 'publicId',
    description: 'Public id of the video (11 URL-safe characters)',
    example: 'dQw4w9WgXcQ',
  })
  @ApiResponse({
    status: 200,
    description: 'Signed URL for download',
    type: MediaUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'No video has this public id, or it belongs to another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video has not been processed, or its processing failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }
}
