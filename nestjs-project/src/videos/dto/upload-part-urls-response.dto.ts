import { ApiProperty } from '@nestjs/swagger';

export class UploadPartUrlDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({
    description:
      'Signed URL: send the bytes of the part to it with `PUT` and keep the `ETag` header of the response',
  })
  url: string;
}

export class UploadPartUrlsResponseDto {
  @ApiProperty({ type: [UploadPartUrlDto] })
  parts: UploadPartUrlDto[];

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the URLs stop being accepted by the storage server',
  })
  expires_at: Date;
}
