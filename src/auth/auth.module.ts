import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { REDIS_CLIENT } from './redis.token';
import Redis from 'ioredis';
import { GoTrueSimulatorModule } from '../gotrue-simulator/gotrue-simulator.module';

@Module({
  imports: [GoTrueSimulatorModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    {
      provide: REDIS_CLIENT,
      useFactory: () =>
        new Redis({
          host: process.env.REDIS_HOST ?? 'localhost',
          port: Number(process.env.REDIS_PORT ?? 6379),
          lazyConnect: true,
        }),
    },
  ],
  exports: [AuthService],
})
export class AuthModule {}
