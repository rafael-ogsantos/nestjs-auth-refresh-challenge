import { Module } from '@nestjs/common';
import { GoTrueMockModule } from './gotrue-mock/gotrue-mock.module';

@Module({ imports: [GoTrueMockModule] })
export class AppModule {}
