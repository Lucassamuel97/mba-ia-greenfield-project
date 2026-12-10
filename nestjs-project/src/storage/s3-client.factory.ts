import { S3Client } from '@aws-sdk/client-s3';
import type { ConfigType } from '@nestjs/config';
import type storageConfig from '../config/storage.config';

export type StorageConfig = ConfigType<typeof storageConfig>;

// `forcePathStyle` puts the bucket in the URL path, which is what an
// S3-compatible server on a plain host name expects. `WHEN_REQUIRED` keeps the
// SDK from adding checksums that presigned uploads cannot carry.
export function createS3Client(
  config: StorageConfig,
  endpoint: string,
): S3Client {
  return new S3Client({
    endpoint,
    region: config.region,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}
