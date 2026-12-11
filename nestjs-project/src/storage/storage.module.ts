import type { S3Client } from '@aws-sdk/client-s3';
import { Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import storageConfig from '../config/storage.config';
import { createS3Client, type StorageConfig } from './s3-client.factory';
import { StorageBootstrapService } from './storage-bootstrap.service';
import { S3_INTERNAL_CLIENT, S3_PUBLIC_CLIENT } from './storage.constants';
import { StorageService } from './storage.service';

@Module({
  providers: [
    {
      // Sends every request the API and the worker make themselves.
      provide: S3_INTERNAL_CLIENT,
      inject: [storageConfig.KEY],
      useFactory: (config: StorageConfig) =>
        createS3Client(config, config.endpoint),
    },
    {
      // Never sends a request: it only signs URLs for the client, so the host
      // in the signature is the one the client will call.
      provide: S3_PUBLIC_CLIENT,
      inject: [storageConfig.KEY],
      useFactory: (config: StorageConfig) =>
        createS3Client(config, config.publicEndpoint),
    },
    StorageBootstrapService,
    StorageService,
  ],
  exports: [StorageService],
})
export class StorageModule implements OnModuleDestroy {
  constructor(
    @Inject(S3_INTERNAL_CLIENT) private readonly internalClient: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly publicClient: S3Client,
  ) {}

  onModuleDestroy(): void {
    this.internalClient.destroy();
    this.publicClient.destroy();
  }
}
