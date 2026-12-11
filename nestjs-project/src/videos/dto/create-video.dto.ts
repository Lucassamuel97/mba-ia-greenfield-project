import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

export class CreateVideoDto {
  /**
   * Original name of the file that will be uploaded.
   * @example "Minha Aula.mp4"
   */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  /**
   * Media type of the file. Only `video/mp4` and `video/webm` are accepted.
   * @example "video/mp4"
   */
  @IsString()
  @IsNotEmpty()
  content_type: string;

  /**
   * Size of the file in bytes, at most 10 GiB.
   * @example 150000000
   */
  @IsInt()
  @Min(1)
  size_bytes: number;
}
