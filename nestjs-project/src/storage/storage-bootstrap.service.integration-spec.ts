import {
  GetBucketPolicyCommand,
  HeadBucketCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import {
  createTestS3Client,
  createTestStorageConfig,
  removeTestBuckets,
} from '../test/storage';
import { StorageBootstrapService } from './storage-bootstrap.service';
import { StorageModule } from './storage.module';

const THUMBNAIL_KEY = 'public-check/thumbnail.jpg';
const VIDEO_KEY = 'private-check/original';

describe('StorageBootstrapService (integration)', () => {
  const config = createTestStorageConfig();
  let module: TestingModule;
  let client: S3Client;
  let bootstrap: StorageBootstrapService;

  const objectUrl = (bucket: string, key: string) =>
    `${config.endpoint}/${bucket}/${key}`;

  beforeAll(async () => {
    // Start from a server without the test buckets, whatever a previous run left.
    await removeTestBuckets(config);

    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(config)
      .compile();

    // init() runs the application bootstrap hooks, as the real startup does.
    await module.init();

    client = createTestS3Client(config);
    bootstrap = module.get(StorageBootstrapService);

    await client.send(
      new PutObjectCommand({
        Bucket: config.thumbnailsBucket,
        Key: THUMBNAIL_KEY,
        Body: Buffer.from('thumbnail bytes'),
        ContentType: 'image/jpeg',
      }),
    );
    await client.send(
      new PutObjectCommand({
        Bucket: config.videosBucket,
        Key: VIDEO_KEY,
        Body: Buffer.from('video bytes'),
      }),
    );
  });

  afterAll(async () => {
    client?.destroy();
    await module?.close();
    await removeTestBuckets(config);
  });

  it('should create both buckets on application bootstrap', async () => {
    await expect(
      client.send(new HeadBucketCommand({ Bucket: config.videosBucket })),
    ).resolves.toBeDefined();
    await expect(
      client.send(new HeadBucketCommand({ Bucket: config.thumbnailsBucket })),
    ).resolves.toBeDefined();
  });

  it('should serve thumbnails to anonymous requests', async () => {
    const response = await fetch(
      objectUrl(config.thumbnailsBucket, THUMBNAIL_KEY),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('thumbnail bytes');
  });

  it('should refuse anonymous requests to the videos bucket', async () => {
    const response = await fetch(objectUrl(config.videosBucket, VIDEO_KEY));

    expect(response.status).toBe(403);
  });

  it('should leave the buckets unchanged when the bootstrap runs again', async () => {
    const policyBefore = await client.send(
      new GetBucketPolicyCommand({ Bucket: config.thumbnailsBucket }),
    );

    await expect(bootstrap.onApplicationBootstrap()).resolves.toBeUndefined();

    const policyAfter = await client.send(
      new GetBucketPolicyCommand({ Bucket: config.thumbnailsBucket }),
    );
    expect(policyAfter.Policy).toBe(policyBefore.Policy);

    // Objects stored before the second run are still there.
    const thumbnail = await fetch(
      objectUrl(config.thumbnailsBucket, THUMBNAIL_KEY),
    );
    expect(thumbnail.status).toBe(200);
  });

  it('should answer CORS for a browser origin and expose the ETag header', async () => {
    const origin = 'http://localhost:3001';

    const preflight = await fetch(objectUrl(config.videosBucket, VIDEO_KEY), {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(preflight.headers.get('access-control-allow-methods')).toContain(
      'PUT',
    );

    const response = await fetch(
      objectUrl(config.thumbnailsBucket, THUMBNAIL_KEY),
      { headers: { Origin: origin } },
    );
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect(
      response.headers.get('access-control-expose-headers')?.toLowerCase(),
    ).toContain('etag');
  });
});
