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
      useFactory: () => {
        const client = new Redis({
          host: process.env.REDIS_HOST ?? 'localhost',
          port: Number(process.env.REDIS_PORT ?? 6379),
          lazyConnect: true,
          // Fail fast: evita 20 retentativas e 10s de espera quando Redis
          // não está disponível. O lock retorna 503 imediatamente.
          maxRetriesPerRequest: 1,
        });
        // Sem esse handler o ioredis emite um unhandled error event que
        // derruba o processo Node.js em caso de conexão recusada.
        client.on('error', () => {});
        return client;
      },
    },
  ],
  exports: [AuthService],
})
export class AuthModule {}
