import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import storageConfig from '../config/storage.config';
import type { StorageConfig } from './s3-client.factory';
import {
  S3_INTERNAL_CLIENT,
  THUMBNAILS_PUBLIC_READ_SID,
} from './storage.constants';

const BUCKET_ALREADY_EXISTS_ERRORS = [
  'BucketAlreadyOwnedByYou',
  'BucketAlreadyExists',
];

/**
 * Prepares the storage server when the application starts: both buckets and
 * the public-read policy of the thumbnails bucket. Every step overwrites or
 * skips, so running it again leaves the server as it was.
 *
 * Two things are deliberately left to the server, because the local one
 * (MinIO) does not implement the corresponding S3 operations:
 * - CORS: MinIO answers CORS for every bucket by default.
 * - Abandoned multipart uploads: MinIO discards them through its own
 *   stale-upload cleanup (see `compose.yaml`). On AWS S3 this is an
 *   `AbortIncompleteMultipartUpload` lifecycle rule provisioned with the bucket.
 */
@Injectable()
export class StorageBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StorageBootstrapService.name);

  constructor(
    @Inject(S3_INTERNAL_CLIENT) private readonly client: S3Client,
    @Inject(storageConfig.KEY) private readonly config: StorageConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ensureBucket(this.config.videosBucket);
    await this.ensureBucket(this.config.thumbnailsBucket);
    await this.allowPublicRead(this.config.thumbnailsBucket);
  }

  private async ensureBucket(bucket: string): Promise<void> {
    if (await this.bucketExists(bucket)) {
      return;
    }

    try {
      await this.client.send(new CreateBucketCommand({ Bucket: bucket }));
      this.logger.log(`Created bucket "${bucket}"`);
    } catch (error) {
      // The API and the worker start together and may both try to create it.
      if (
        error instanceof S3ServiceException &&
        BUCKET_ALREADY_EXISTS_ERRORS.includes(error.name)
      ) {
        return;
      }
      throw error;
    }
  }

  private async bucketExists(bucket: string): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: bucket }));
      return true;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      ) {
        return false;
      }
      throw error;
    }
  }

  private async allowPublicRead(bucket: string): Promise<void> {
    const policy = {
      Version: '2012-10-17',
      Statement: [
        {
          Sid: THUMBNAILS_PUBLIC_READ_SID,
          Effect: 'Allow',
          Principal: { AWS: ['*'] },
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${bucket}/*`],
        },
      ],
    };

    await this.client.send(
      new PutBucketPolicyCommand({
        Bucket: bucket,
        Policy: JSON.stringify(policy),
      }),
    );
  }
}
