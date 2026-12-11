import { registerAs } from '@nestjs/config';

export const DEFAULT_VIDEO_MAX_SIZE_BYTES = 10 * 1024 ** 3; // 10 GiB
export const DEFAULT_VIDEO_UPLOAD_PART_SIZE_BYTES = 64 * 1024 ** 2; // 64 MiB
// Smallest part S3 accepts in a multipart upload (the last part may be smaller).
export const MIN_VIDEO_UPLOAD_PART_SIZE_BYTES = 5 * 1024 ** 2; // 5 MiB

export default registerAs('videos', () => ({
  maxSizeBytes: parseInt(
    process.env.VIDEO_MAX_SIZE_BYTES || String(DEFAULT_VIDEO_MAX_SIZE_BYTES),
    10,
  ),
  uploadPartSizeBytes: parseInt(
    process.env.VIDEO_UPLOAD_PART_SIZE_BYTES ||
      String(DEFAULT_VIDEO_UPLOAD_PART_SIZE_BYTES),
    10,
  ),
}));
