import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';
import storageConfig from '../config/storage.config';
import type { StorageConfig } from './s3-client.factory';
import {
  S3_INTERNAL_CLIENT,
  S3_PUBLIC_CLIENT,
  STORAGE_LIST_PARTS_PAGE_SIZE,
  THUMBNAIL_CONTENT_TYPE,
} from './storage.constants';
import {
  StorageInvalidPartsError,
  StorageUploadNotFoundError,
} from './storage.errors';

export type StorageBucket = 'videos' | 'thumbnails';

/** A part already stored in a multipart upload. */
export interface StoragePart {
  partNumber: number;
  sizeBytes: number;
  etag: string;
}

/** A part as the client reports it when completing the upload. */
export interface CompletedStoragePart {
  partNumber: number;
  etag: string;
}

export interface PresignedUrl {
  url: string;
  expiresAt: Date;
}

export interface PresignDownloadOptions {
  /**
   * Who will call the URL. `client` signs for the public address of the
   * storage server; `internal` signs for the address the containers use.
   */
  audience: 'client' | 'internal';
  /** When set, the response is served as a download saved under this name. */
  filename?: string;
}

const INVALID_PARTS_ERRORS = [
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
  'MalformedXML',
];
const UPLOAD_NOT_FOUND_ERROR = 'NoSuchUpload';

/**
 * Builds a `Content-Disposition` value that forces a download. The quoted
 * name is an ASCII fallback; `filename*` carries the real name for clients
 * that support it (every current browser).
 */
function attachmentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Every storage operation the API and the worker need. It is the only place
 * that chooses which S3 client signs a URL: the host is part of the signature,
 * so a URL must be signed for the address its caller will use.
 */
@Injectable()
export class StorageService {
  constructor(
    @Inject(S3_INTERNAL_CLIENT) private readonly internalClient: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly publicClient: S3Client,
    @Inject(storageConfig.KEY) private readonly config: StorageConfig,
  ) {}

  /** Starts a multipart upload in the videos bucket and returns its id. */
  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const { UploadId } = await this.internalClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.videosBucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!UploadId) {
      throw new Error('The storage server did not return an upload id');
    }
    return UploadId;
  }

  /** Lists every part stored so far, in part-number order. */
  async listParts(
    key: string,
    uploadId: string,
    pageSize: number = STORAGE_LIST_PARTS_PAGE_SIZE,
  ): Promise<StoragePart[]> {
    const parts: StoragePart[] = [];
    let marker: string | undefined;

    do {
      const page = await this.translatingUploadErrors(() =>
        this.internalClient.send(
          new ListPartsCommand({
            Bucket: this.config.videosBucket,
            Key: key,
            UploadId: uploadId,
            MaxParts: pageSize,
            PartNumberMarker: marker,
          }),
        ),
      );
      for (const part of page.Parts ?? []) {
        if (part.PartNumber === undefined || part.ETag === undefined) {
          throw new Error('The storage server returned an incomplete part');
        }
        parts.push({
          partNumber: part.PartNumber,
          sizeBytes: part.Size ?? 0,
          etag: part.ETag,
        });
      }
      marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
    } while (marker !== undefined);

    return parts;
  }

  /** Assembles the stored parts into the final object. */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedStoragePart[],
  ): Promise<void> {
    if (parts.length === 0) {
      throw new StorageInvalidPartsError();
    }

    await this.translatingUploadErrors(() =>
      this.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.config.videosBucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((part) => ({
              PartNumber: part.partNumber,
              ETag: part.etag,
            })),
          },
        }),
      ),
    );
  }

  /** Cancels the upload and discards the parts stored for it. */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.translatingUploadErrors(() =>
      this.internalClient.send(
        new AbortMultipartUploadCommand({
          Bucket: this.config.videosBucket,
          Key: key,
          UploadId: uploadId,
        }),
      ),
    );
  }

  /** Signs the URL the client uses to send one part straight to the storage. */
  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<PresignedUrl> {
    const { expiresAt, ...signing } = this.signingWindow(
      this.config.uploadUrlExpiresSeconds,
    );
    const url = await getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.config.videosBucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      signing,
    );
    return { url, expiresAt };
  }

  /** Signs a URL that reads an object of the videos bucket. */
  async presignDownload(
    key: string,
    options: PresignDownloadOptions,
  ): Promise<PresignedUrl> {
    const client =
      options.audience === 'client' ? this.publicClient : this.internalClient;

    const { expiresAt, ...signing } = this.signingWindow(
      this.config.downloadUrlExpiresSeconds,
    );
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: this.config.videosBucket,
        Key: key,
        ...(options.filename !== undefined && {
          ResponseContentDisposition: attachmentDisposition(options.filename),
        }),
      }),
      signing,
    );
    return { url, expiresAt };
  }

  /** Size in bytes of an object of the videos bucket. */
  async getObjectSize(key: string): Promise<number> {
    const { ContentLength } = await this.internalClient.send(
      new HeadObjectCommand({ Bucket: this.config.videosBucket, Key: key }),
    );
    if (ContentLength === undefined) {
      throw new Error('The storage server did not return the object size');
    }
    return ContentLength;
  }

  /** Whether the videos bucket has an object under this key. */
  async objectExists(key: string): Promise<boolean> {
    try {
      await this.internalClient.send(
        new HeadObjectCommand({ Bucket: this.config.videosBucket, Key: key }),
      );
      return true;
    } catch (error) {
      // An absent object is an answer to the question, not a failure.
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      ) {
        return false;
      }
      throw error;
    }
  }

  async putThumbnail(key: string, body: Buffer): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.config.thumbnailsBucket,
        Key: key,
        Body: body,
        ContentType: THUMBNAIL_CONTENT_TYPE,
      }),
    );
  }

  async deleteObject(bucket: StorageBucket, key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: this.bucketName(bucket), Key: key }),
    );
  }

  /**
   * Stable, unsigned URL of a thumbnail. It works because the thumbnails
   * bucket is readable by anyone.
   */
  thumbnailPublicUrl(key: string): string {
    const endpoint = this.config.publicEndpoint.replace(/\/+$/, '');
    const path = key.split('/').map(encodeURIComponent).join('/');
    return `${endpoint}/${this.config.thumbnailsBucket}/${path}`;
  }

  private bucketName(bucket: StorageBucket): string {
    return bucket === 'videos'
      ? this.config.videosBucket
      : this.config.thumbnailsBucket;
  }

  /**
   * The signature carries its date in whole seconds. Fixing that date here
   * makes `expiresAt` the exact instant the storage server stops accepting
   * the URL, instead of an estimate up to a second late.
   */
  private signingWindow(expiresInSeconds: number): {
    expiresIn: number;
    signingDate: Date;
    expiresAt: Date;
  } {
    const signingDate = new Date(Math.floor(Date.now() / 1000) * 1000);
    return {
      expiresIn: expiresInSeconds,
      signingDate,
      expiresAt: new Date(signingDate.getTime() + expiresInSeconds * 1000),
    };
  }

  private async translatingUploadErrors<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof S3ServiceException) {
        if (error.name === UPLOAD_NOT_FOUND_ERROR) {
          throw new StorageUploadNotFoundError({ cause: error });
        }
        if (INVALID_PARTS_ERRORS.includes(error.name)) {
          throw new StorageInvalidPartsError({ cause: error });
        }
      }
      throw error;
    }
  }
}
