import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import type { StorageConfig } from './s3-client.factory';
import { StorageBootstrapService } from './storage-bootstrap.service';
import { S3_INTERNAL_CLIENT, S3_PUBLIC_CLIENT } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const config: StorageConfig = {
  endpoint: 'http://storage.internal:9000',
  publicEndpoint: 'http://storage.public:9000',
  region: 'us-east-1',
  accessKeyId: 'access-key',
  secretAccessKey: 'secret-key',
  videosBucket: 'videos',
  thumbnailsBucket: 'thumbnails',
  uploadUrlExpiresSeconds: 3600,
  downloadUrlExpiresSeconds: 900,
};

async function endpointOf(client: S3Client): Promise<string> {
  const endpoint = await client.config.endpoint!();
  return `${endpoint.protocol}//${endpoint.hostname}:${endpoint.port}`;
}

describe('StorageModule', () => {
  it('should compile and give each client its own endpoint', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [storageConfig],
        }),
        StorageModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(config)
      .compile();

    const internalClient = module.get<S3Client>(S3_INTERNAL_CLIENT);
    const publicClient = module.get<S3Client>(S3_PUBLIC_CLIENT);

    expect(module.get(StorageBootstrapService)).toBeDefined();
    expect(module.get(StorageService)).toBeDefined();
    expect(await endpointOf(internalClient)).toBe(config.endpoint);
    expect(await endpointOf(publicClient)).toBe(config.publicEndpoint);
    expect(internalClient.config.forcePathStyle).toBe(true);
    expect(await internalClient.config.requestChecksumCalculation()).toBe(
      'WHEN_REQUIRED',
    );
    expect(await publicClient.config.requestChecksumCalculation()).toBe(
      'WHEN_REQUIRED',
    );

    await module.close();
  });
});
