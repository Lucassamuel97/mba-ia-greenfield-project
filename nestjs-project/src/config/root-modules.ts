import { BullModule } from '@nestjs/bullmq';
import type { DynamicModule } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import appConfig from './app.config';
import authConfig from './auth.config';
import databaseConfig from './database.config';
import { envValidationSchema } from './env.validation';
import mailConfig from './mail.config';
import queueConfig from './queue.config';
import storageConfig from './storage.config';
import swaggerConfig from './swagger.config';
import videosConfig from './videos.config';

// The infrastructure modules both processes of this project start with: the
// API (`AppModule`) and the video worker (`WorkerModule`). Declaring them
// once keeps the two reading the same configuration the same way.

/** Global configuration: every namespace, validated against the same schema. */
export function createConfigRootModule(): Promise<DynamicModule> {
  return ConfigModule.forRoot({
    isGlobal: true,
    load: [
      appConfig,
      authConfig,
      databaseConfig,
      mailConfig,
      swaggerConfig,
      storageConfig,
      queueConfig,
      videosConfig,
    ],
    validationSchema: envValidationSchema,
    validationOptions: { allowUnknown: true, abortEarly: false },
  });
}

/** The PostgreSQL connection. Entities come from each module's `forFeature`. */
export function createDatabaseRootModule(): DynamicModule {
  return TypeOrmModule.forRootAsync({
    imports: [ConfigModule],
    inject: [databaseConfig.KEY],
    useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
      type: 'postgres',
      host: dbConfig.host,
      port: dbConfig.port,
      username: dbConfig.username,
      password: dbConfig.password,
      database: dbConfig.name,
      autoLoadEntities: true,
      synchronize: false,
    }),
  });
}

/** The Redis connection every queue of the process shares. */
export function createQueueRootModule(): DynamicModule {
  return BullModule.forRootAsync({
    inject: [queueConfig.KEY],
    useFactory: (config: ConfigType<typeof queueConfig>) => ({
      connection: { host: config.host, port: config.port },
      prefix: config.prefix,
    }),
  });
}
