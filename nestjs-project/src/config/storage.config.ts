import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  // Address the API and the worker use to reach the storage server: the
  // Compose service name, never localhost.
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  // Address the client (browser) uses. Only used to sign URLs handed to it.
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY_ID!,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  videosBucket: process.env.S3_BUCKET_VIDEOS || 'streamtube-videos',
  thumbnailsBucket: process.env.S3_BUCKET_THUMBNAILS || 'streamtube-thumbnails',
  uploadUrlExpiresSeconds: parseInt(
    process.env.S3_UPLOAD_URL_EXPIRES_SECONDS || '3600',
    10,
  ),
  downloadUrlExpiresSeconds: parseInt(
    process.env.S3_DOWNLOAD_URL_EXPIRES_SECONDS || '900',
    10,
  ),
}));
