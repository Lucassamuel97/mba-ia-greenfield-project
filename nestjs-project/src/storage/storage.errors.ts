// Storage failures the callers are expected to handle. They carry no HTTP
// meaning: the service that calls the storage turns them into domain exceptions.

/** The storage server refused the list of parts given to complete an upload. */
export class StorageInvalidPartsError extends Error {
  constructor(options?: ErrorOptions) {
    super('The storage server rejected the list of upload parts', options);
    this.name = 'StorageInvalidPartsError';
  }
}

/** The multipart upload does not exist: never created, completed or aborted. */
export class StorageUploadNotFoundError extends Error {
  constructor(options?: ErrorOptions) {
    super('The multipart upload does not exist on the storage server', options);
    this.name = 'StorageUploadNotFoundError';
  }
}
