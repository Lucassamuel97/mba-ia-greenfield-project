import { ConfigModule } from '@nestjs/config';
import { envValidationSchema } from './env.validation';
import queueConfig from './queue.config';
import storageConfig from './storage.config';
import videosConfig from './videos.config';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ACCESS_KEY_ID: 'access-key',
  S3_SECRET_ACCESS_KEY: 'secret-key',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({}) as {
      value: { SWAGGER_ENABLED: string };
      error: unknown;
    };
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage, queue and upload limits', () => {
  const withoutKey = (key: keyof typeof requiredEnv) => {
    const env: Record<string, string> = { ...requiredEnv };
    delete env[key];
    return envValidationSchema.validate(env, {
      allowUnknown: true,
      abortEarly: false,
    });
  };

  it('should reject a missing S3_ACCESS_KEY_ID', () => {
    const { error } = withoutKey('S3_ACCESS_KEY_ID');
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_ACCESS_KEY_ID');
  });

  it('should reject a missing S3_SECRET_ACCESS_KEY', () => {
    const { error } = withoutKey('S3_SECRET_ACCESS_KEY');
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_SECRET_ACCESS_KEY');
  });

  it('should apply the defaults when only the required keys are set', () => {
    const { value, error } = validate({}) as {
      value: Record<string, string | number>;
      error: unknown;
    };

    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      S3_ENDPOINT: 'http://minio:9000',
      S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
      S3_REGION: 'us-east-1',
      S3_BUCKET_VIDEOS: 'streamtube-videos',
      S3_BUCKET_THUMBNAILS: 'streamtube-thumbnails',
      S3_UPLOAD_URL_EXPIRES_SECONDS: 3600,
      S3_DOWNLOAD_URL_EXPIRES_SECONDS: 900,
      REDIS_HOST: 'redis',
      REDIS_PORT: 6379,
      QUEUE_PREFIX: 'bull',
      VIDEO_MAX_SIZE_BYTES: 10737418240,
      VIDEO_UPLOAD_PART_SIZE_BYTES: 67108864,
    });
  });

  it('should reject a part size below the 5 MiB minimum', () => {
    const { error } = validate({ VIDEO_UPLOAD_PART_SIZE_BYTES: '5242879' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('VIDEO_UPLOAD_PART_SIZE_BYTES');
  });

  it('should accept a part size of exactly 5 MiB', () => {
    const { error } = validate({ VIDEO_UPLOAD_PART_SIZE_BYTES: '5242880' });
    expect(error).toBeUndefined();
  });

  it('should reject a presigned URL lifetime above 7 days', () => {
    const { error } = validate({ S3_DOWNLOAD_URL_EXPIRES_SECONDS: '604801' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_DOWNLOAD_URL_EXPIRES_SECONDS');
  });

  it('should reject an endpoint that is not a URL', () => {
    const { error } = validate({ S3_ENDPOINT: 'minio' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_ENDPOINT');
  });
});

describe('config namespaces — storage, queue and videos', () => {
  const keys = [
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_REGION',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_BUCKET_VIDEOS',
    'S3_BUCKET_THUMBNAILS',
    'S3_UPLOAD_URL_EXPIRES_SECONDS',
    'S3_DOWNLOAD_URL_EXPIRES_SECONDS',
    'REDIS_HOST',
    'REDIS_PORT',
    'QUEUE_PREFIX',
    'VIDEO_MAX_SIZE_BYTES',
    'VIDEO_UPLOAD_PART_SIZE_BYTES',
  ];
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) {
      delete process.env[key];
    }
    process.env.S3_ACCESS_KEY_ID = requiredEnv.S3_ACCESS_KEY_ID;
    process.env.S3_SECRET_ACCESS_KEY = requiredEnv.S3_SECRET_ACCESS_KEY;
  });

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  });

  it('should resolve the defaults when only the required keys are set', () => {
    expect(storageConfig()).toEqual({
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://localhost:9000',
      region: 'us-east-1',
      accessKeyId: 'access-key',
      secretAccessKey: 'secret-key',
      videosBucket: 'streamtube-videos',
      thumbnailsBucket: 'streamtube-thumbnails',
      uploadUrlExpiresSeconds: 3600,
      downloadUrlExpiresSeconds: 900,
    });
    expect(queueConfig()).toEqual({
      host: 'redis',
      port: 6379,
      prefix: 'bull',
    });
    expect(videosConfig()).toEqual({
      maxSizeBytes: 10737418240,
      uploadPartSizeBytes: 67108864,
    });
  });

  it.each(['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'])(
    'should abort the application bootstrap when %s is missing',
    async (key) => {
      delete process.env[key];

      await expect(
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          validationSchema: envValidationSchema,
          validationOptions: { allowUnknown: true, abortEarly: false },
        }),
      ).rejects.toThrow(key);
    },
  );

  it('should read the values from the environment as numbers and strings', () => {
    process.env.S3_ENDPOINT = 'http://storage:9000';
    process.env.S3_PUBLIC_ENDPOINT = 'http://localhost:9100';
    process.env.S3_UPLOAD_URL_EXPIRES_SECONDS = '60';
    process.env.REDIS_PORT = '6380';
    process.env.QUEUE_PREFIX = 'test';
    process.env.VIDEO_MAX_SIZE_BYTES = '1048576';
    process.env.VIDEO_UPLOAD_PART_SIZE_BYTES = '5242880';

    expect(storageConfig()).toMatchObject({
      endpoint: 'http://storage:9000',
      publicEndpoint: 'http://localhost:9100',
      uploadUrlExpiresSeconds: 60,
    });
    expect(queueConfig()).toMatchObject({ port: 6380, prefix: 'test' });
    expect(videosConfig()).toEqual({
      maxSizeBytes: 1048576,
      uploadPartSizeBytes: 5242880,
    });
  });
});
