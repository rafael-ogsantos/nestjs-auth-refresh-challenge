import {
  Controller,
  Post,
  Body,
  Get,
  UseGuards,
  UseInterceptors,
  HttpException,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { AuthService } from './auth.service';
import { JwtGuard } from './guards/jwt.guard';
import { AuthLoggerInterceptor } from './interceptors/auth-logger.interceptor';

class RefreshDto {
  refresh_token!: string;
}

@Controller('auth')
@UseInterceptors(AuthLoggerInterceptor)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('refresh')
  async refresh(@Body() body: RefreshDto) {
    try {
      return await this.auth.refresh(body.refresh_token);
    } catch (err: any) {
      throw new HttpException({ error: err.message }, err.status ?? 500);
    }
  }

  /** Endpoint protegido — valida que o JWT guard e o clock skew funcionam. */
  @Get('me')
  @UseGuards(JwtGuard)
  me(@Req() req: Request) {
    return (req as any).user;
  }
}
