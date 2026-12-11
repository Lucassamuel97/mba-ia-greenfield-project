import { ApiProperty } from '@nestjs/swagger';

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: 67108864 })
  size_bytes: number;

  @ApiProperty({
    description:
      'The `ETag` the storage server returned when the part was sent',
    example: '"9b2cf535f27731c974343645a3985328"',
  })
  etag: string;
}

export class UploadPartsResponseDto {
  @ApiProperty({
    description: 'Size of every part; only the last one may be smaller',
    example: 67108864,
  })
  part_size_bytes: number;

  @ApiProperty({ description: 'Number of parts expected', example: 3 })
  part_count: number;

  @ApiProperty({
    type: [UploadedPartDto],
    description: 'Parts already stored; empty when none was sent yet',
  })
  parts: UploadedPartDto[];
}
