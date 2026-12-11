import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { AuthService } from '../../src/auth/auth.service';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import queueConfig from '../../src/config/queue.config';
import storageConfig from '../../src/config/storage.config';
import type { MailService } from '../../src/mail/mail.service';
import type { StorageConfig } from '../../src/storage/s3-client.factory';
import { cleanAllTables } from '../../src/test/create-test-data-source';
import { createTestQueueConfig } from '../../src/test/queue';
import {
  createTestStorageConfig,
  removeTestBuckets,
} from '../../src/test/storage';

export interface VideoTestApp {
  app: INestApplication<App>;
  dataSource: DataSource;
  /** Storage configuration in use: the test buckets. */
  storage: StorageConfig;
  /** Empties the tables and the rate limiter. Call it in `beforeEach`. */
  reset(): Promise<void>;
  /** Closes the application and removes the test buckets. */
  close(): Promise<void>;
}

/**
 * The whole application, configured as in `main.ts`, with the storage
 * pointed at the test buckets and the queue at the test prefix.
 */
export async function createVideoTestApp(): Promise<VideoTestApp> {
  const storage = createTestStorageConfig();
  // Start from a server without the test buckets, whatever a previous run left.
  await removeTestBuckets(storage);

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue(storage)
    .overrideProvider(queueConfig.KEY)
    .useValue(createTestQueueConfig())
    .compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  const dataSource = moduleFixture.get(DataSource);
  const throttlerStorage =
    moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);

  return {
    app,
    dataSource,
    storage,
    async reset() {
      await cleanAllTables(dataSource);
      throttlerStorage.storage.clear();
    },
    async close() {
      await app.close();
      await removeTestBuckets(storage);
    },
  };
}

/**
 * Creates a user through the real flow — register, confirm the e-mail, log
 * in — and returns the access token.
 */
export async function registerConfirmAndLogin(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<string> {
  const authService = app.get(AuthService);
  const { mailService } = authService as unknown as {
    mailService: MailService;
  };
  let confirmationToken = '';
  jest
    .spyOn(mailService, 'sendConfirmationEmail')
    .mockImplementationOnce((_email: string, _name: string, token: string) => {
      confirmationToken = token;
      return Promise.resolve();
    });

  await request(app.getHttpServer())
    .post('/auth/register')
    .send({ email, password })
    .expect(201);
  await request(app.getHttpServer())
    .get('/auth/confirm-email')
    .query({ token: confirmationToken })
    .expect(204);
  const login = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(200);

  return (login.body as { access_token: string }).access_token;
}
