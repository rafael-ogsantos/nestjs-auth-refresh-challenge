import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { Request } from 'express';
import { JWT_SECRET, JWT_ISSUER } from '../../gotrue-simulator/gotrue-simulator.service';

/**
 * Tolerância a clock skew em segundos.
 * Cobre dessincronização de relógio entre servidores.
 * Documentado em supabase.com/docs/guides/auth/sessions: "servers can often
 * be off sync for tens of seconds, user devices sometimes by minutes."
 * 30s é conservador o suficiente sem criar janela de segurança relevante.
 */
const CLOCK_SKEW_SECONDS = 30;

@Injectable()
export class JwtGuard implements CanActivate {
  private readonly logger = new Logger(JwtGuard.name);

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const token = this.extractToken(req);

    if (!token) {
      this.logger.warn({ event: 'jwt.missing_token', path: req.path });
      throw new UnauthorizedException('missing_token');
    }

    try {
      const payload = jwt.verify(token, JWT_SECRET, {
        issuer: JWT_ISSUER,
        // clockTolerance absorbs skew: o JWT pode parecer expirado por até
        // CLOCK_SKEW_SECONDS sem ser rejeitado.
        clockTolerance: CLOCK_SKEW_SECONDS,
        algorithms: ['HS256'],
      }) as jwt.JwtPayload;

      (req as any).user = { userId: payload.sub, sessionId: payload.session_id };
      return true;
    } catch (err) {
      const reason = err instanceof jwt.TokenExpiredError ? 'token_expired' : 'token_invalid';
      this.logger.warn({
        event: 'jwt.rejected',
        reason,
        path: req.path,
      });
      throw new UnauthorizedException(reason);
    }
  }

  private extractToken(req: Request): string | null {
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Bearer ')) return header.slice(7);
    return null;
  }
}
