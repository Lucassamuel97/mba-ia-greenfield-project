import { BullModule } from '@nestjs/bullmq';
import type { DynamicModule } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';

export type QueueConfig = ConfigType<typeof queueConfig>;

export const TEST_QUEUE_PREFIX = 'streamtube-test';

/**
 * Queue configuration for integration and e2e tests: the Redis of the Compose
 * environment with a key prefix used only by tests, so they never see or
 * change the development queues.
 *
 * Use it with `overrideProvider(queueConfig.KEY).useValue(...)`.
 */
export function createTestQueueConfig(
  overrides: Partial<QueueConfig> = {},
): QueueConfig {
  return { ...queueConfig(), prefix: TEST_QUEUE_PREFIX, ...overrides };
}

/**
 * Removes every job and every key of a queue. Call it before the suite, to
 * drop what an interrupted run left, and in `afterAll`.
 */
export async function emptyTestQueue(queue: Queue): Promise<void> {
  await queue.obliterate({ force: true });
}

/**
 * The root queue connection, registered the way `AppModule` does it. For
 * test modules that use a queue without loading `AppModule`; they also need
 * a global `ConfigModule` that loads `queueConfig`.
 */
export function createTestQueueRootModule(): DynamicModule {
  return BullModule.forRootAsync({
    inject: [queueConfig.KEY],
    useFactory: (config: QueueConfig) => ({
      connection: { host: config.host, port: config.port },
      prefix: config.prefix,
    }),
  });
}
