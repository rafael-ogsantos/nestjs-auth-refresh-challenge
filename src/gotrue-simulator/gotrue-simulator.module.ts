import { Module } from '@nestjs/common';
import { GoTrueSimulator } from './gotrue-simulator.service';
import { GoTrueSimulatorController } from './gotrue-simulator.controller';

@Module({
  controllers: [GoTrueSimulatorController],
  providers: [GoTrueSimulator],
  exports: [GoTrueSimulator],
})
export class GoTrueSimulatorModule {}
