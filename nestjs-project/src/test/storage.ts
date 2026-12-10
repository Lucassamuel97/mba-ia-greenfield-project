import {
  AbortMultipartUploadCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import {
  createS3Client,
  type StorageConfig,
} from '../storage/s3-client.factory';

export const TEST_VIDEOS_BUCKET = 'streamtube-test-videos';
export const TEST_THUMBNAILS_BUCKET = 'streamtube-test-thumbnails';

/**
 * Storage configuration for integration and e2e tests: buckets used only by
 * tests, and the public endpoint equal to the internal one, so that a test
 * running inside the container can call the presigned URLs it receives.
 *
 * Use it with `overrideProvider(storageConfig.KEY).useValue(...)`.
 */
export function createTestStorageConfig(
  overrides: Partial<StorageConfig> = {},
): StorageConfig {
  const base = storageConfig();
  return {
    ...base,
    publicEndpoint: base.endpoint,
    videosBucket: TEST_VIDEOS_BUCKET,
    thumbnailsBucket: TEST_THUMBNAILS_BUCKET,
    ...overrides,
  };
}

export function createTestS3Client(config: StorageConfig): S3Client {
  return createS3Client(config, config.endpoint);
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof S3ServiceException &&
    error.$metadata.httpStatusCode === 404
  );
}

async function emptyBucket(client: S3Client, bucket: string): Promise<void> {
  const uploads = await client.send(
    new ListMultipartUploadsCommand({ Bucket: bucket }),
  );
  for (const upload of uploads.Uploads ?? []) {
    await client.send(
      new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: upload.Key,
        UploadId: upload.UploadId,
      }),
    );
  }

  let continuationToken: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ContinuationToken: continuationToken,
      }),
    );
    for (const object of page.Contents ?? []) {
      await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }),
      );
    }
    continuationToken = page.NextContinuationToken;
  } while (continuationToken);
}

/** Empties and removes the test buckets. Call it in `afterAll`. */
export async function removeTestBuckets(config: StorageConfig): Promise<void> {
  const client = createTestS3Client(config);
  try {
    for (const bucket of [config.videosBucket, config.thumbnailsBucket]) {
      try {
        await emptyBucket(client, bucket);
        await client.send(new DeleteBucketCommand({ Bucket: bucket }));
      } catch (error) {
        if (!isNotFound(error)) {
          throw error;
        }
      }
    }
  } finally {
    client.destroy();
  }
}
