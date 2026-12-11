import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import {
  createConfigRootModule,
  createDatabaseRootModule,
  createQueueRootModule,
} from './config/root-modules';
import { VideosModule } from './videos/videos.module';

@Module({
  imports: [
    createConfigRootModule(),
    createDatabaseRootModule(),
    createQueueRootModule(),
    AuthModule,
    VideosModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
