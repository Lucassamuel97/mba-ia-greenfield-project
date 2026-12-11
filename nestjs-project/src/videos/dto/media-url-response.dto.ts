import { ApiProperty } from '@nestjs/swagger';

export class MediaUrlResponseDto {
  @ApiProperty({
    description:
      'Signed URL of the video file, served by the storage server. Call it with a plain `GET`, without the `Authorization` header',
  })
  url: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the URL stops being accepted by the storage server',
  })
  expires_at: Date;
}
