import { Body, Controller, HttpCode, Post, HttpException } from '@nestjs/common';
import { GoTrueSimulator, GoTrueError } from './gotrue-simulator.service';

class RefreshBody {
  grant_type!: string;
  refresh_token!: string;
}

/**
 * Exposes the simulator as an HTTP endpoint inside the same NestJS process.
 * Mirrors the real GoTrue POST /token surface.
 */
@Controller('mock')
export class GoTrueSimulatorController {
  constructor(private readonly simulator: GoTrueSimulator) {}

  @Post('token')
  @HttpCode(200)
  token(@Body() body: RefreshBody) {
    if (body.grant_type !== 'refresh_token') {
      throw new HttpException({ error: 'unsupported_grant_type' }, 400);
    }
    try {
      return this.simulator.exchange(body.refresh_token);
    } catch (err) {
      if (err instanceof GoTrueError) {
        throw new HttpException({ error: err.code }, err.status);
      }
      throw err;
    }
  }
}
