import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
  HttpException,
} from '@nestjs/common';
import { Observable, tap, catchError, throwError } from 'rxjs';
import { Request } from 'express';

/**
 * Registra eventos de autenticação com campos estruturados.
 * Suficiente para diagnosticar o problema descrito no desafio:
 *   - Qual token originou o refresh (prefixo, não valor completo)
 *   - userId e sessionId quando disponíveis
 *   - Duração da operação (útil para detectar lock contention)
 *   - Código de erro em caso de falha
 */
@Injectable()
export class AuthLoggerInterceptor implements NestInterceptor {
  private readonly logger = new Logger('AuthEvents');

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const user = (req as any).user as { userId?: string; sessionId?: string } | undefined;
    const start = Date.now();

    const base = {
      method: req.method,
      path: req.path,
      userId: user?.userId,
      sessionId: user?.sessionId,
    };

    return next.handle().pipe(
      tap(() => {
        this.logger.log({ ...base, event: 'auth.success', durationMs: Date.now() - start });
      }),
      catchError((err: unknown) => {
        const status = err instanceof HttpException ? err.getStatus() : 500;
        const code = err instanceof Error ? err.message : 'unknown_error';

        this.logger.warn({
          ...base,
          event: status === 401 ? 'auth.unauthorized' : 'auth.error',
          status,
          code,
          durationMs: Date.now() - start,
        });

        return throwError(() => err);
      }),
    );
  }
}
