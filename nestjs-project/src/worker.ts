import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  // An application context has no HTTP server: the process only consumes
  // the queue.
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // On SIGTERM or SIGINT the queue worker is closed, which waits for the
  // job in progress to finish before the process exits.
  app.enableShutdownHooks();
}
void bootstrap();
