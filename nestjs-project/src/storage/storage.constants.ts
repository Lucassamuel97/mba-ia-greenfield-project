// Injection tokens of the two S3 clients. Both talk to the same storage
// server; they differ only in the address they are configured with.
export const S3_INTERNAL_CLIENT = Symbol('S3_INTERNAL_CLIENT');
export const S3_PUBLIC_CLIENT = Symbol('S3_PUBLIC_CLIENT');

export const THUMBNAILS_PUBLIC_READ_SID = 'PublicReadThumbnails';

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

// Parts requested per call when listing a multipart upload. 1000 is the most
// an S3 server returns in one page.
export const STORAGE_LIST_PARTS_PAGE_SIZE = 1000;

// Object keys always use the internal video id, never the public id.
export function originalObjectKey(videoId: string): string {
  return `${videoId}/original`;
}

export function thumbnailObjectKey(videoId: string): string {
  return `${videoId}/thumbnail.jpg`;
}
