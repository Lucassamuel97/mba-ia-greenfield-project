import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  host: process.env.REDIS_HOST || 'redis',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  // Key prefix of every queue. Tests use their own prefix so they never touch
  // the development queues.
  prefix: process.env.QUEUE_PREFIX || 'bull',
}));
