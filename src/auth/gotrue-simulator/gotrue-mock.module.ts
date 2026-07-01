import { Module } from '@nestjs/common';
import { GoTrueSimulator } from './gotrue-simulator.service';
import { GoTrueMockController } from './gotrue-mock.controller';

@Module({
  controllers: [GoTrueMockController],
  providers: [GoTrueSimulator],
  exports: [GoTrueSimulator],
})
export class GoTrueMockModule {}
