import { Injectable, Inject, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { randomBytes } from 'crypto';
import { GoTrueSimulator, TokenPair, GoTrueError } from '../gotrue-simulator/gotrue-simulator.service';
import { REDIS_CLIENT } from './redis.token';

/**
 * Chave do lock no Redis: escopo por refresh token, não por usuário.
 * Isso evita serializar sessões independentes do mesmo usuário.
 */
const lockKey = (token: string) => `refresh:lock:${token}`;

/**
 * Chave do resultado cacheado.
 * Fica vivo pelo mesmo TTL do lock para cobrir a janela pós-liberação.
 */
const cacheKey = (token: string) => `refresh:result:${token}`;

/**
 * TTL do lock em milissegundos.
 * Deve ser maior que o pior caso de latência do GoTrue.
 * Trade-off documentado: se o processo crashar segurando o lock,
 * concorrentes aguardam até o TTL expirar antes de tentar novamente.
 * Ver README § Known Limitations.
 */
const LOCK_TTL_MS = 30_000;

/**
 * Tempo máximo que uma requisição aguarda para adquirir o lock.
 * Escolha conservadora: cobre o caso de múltiplas abas disparando juntas,
 * sem deixar o usuário esperando indefinidamente.
 */
const LOCK_WAIT_MS = 10_000;

/** Intervalo de polling com jitter para evitar thundering herd. */
const poll = () =>
  new Promise<void>((r) => setTimeout(r, 20 + Math.random() * 30));

/**
 * Lua script para release atômico.
 * Só deleta a chave se o valor for o fencing token desta instância —
 * impede que um lock expirado seja liberado por um processo tardio.
 */
const RELEASE_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly goTrue: GoTrueSimulator,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /**
   * Troca um refresh token por um novo par access/refresh.
   *
   * Fluxo de sincronização:
   *   1. Fast path: resultado já cacheado? Retorna sem lock.
   *   2. Adquire lock distribuído (SET NX PX).
   *   3. Re-checa cache dentro do lock — corrige a janela TOCTOU onde
   *      outra instância pode ter completado o refresh enquanto aguardávamos.
   *   4. Chama o GoTrue (simulador).
   *   5. Armazena resultado no cache.
   *   6. Libera lock via Lua script com fencing token.
   */
  async refresh(refreshToken: string): Promise<TokenPair> {
    // 1. Fast path
    const cached = await this.getCached(refreshToken);
    if (cached) {
      this.logger.log({ event: 'refresh.cache_hit', token_prefix: refreshToken.slice(0, 6) });
      return cached;
    }

    const fence = randomBytes(16).toString('hex');
    const lKey = lockKey(refreshToken);
    const acquired = await this.acquireLock(lKey, fence);

    if (!acquired) {
      this.logger.warn({ event: 'refresh.lock_timeout', token_prefix: refreshToken.slice(0, 6) });
      throw Object.assign(new Error('lock_timeout'), { status: 503 });
    }

    try {
      // 3. Re-check dentro do lock (TOCTOU fix)
      const cachedAfterLock = await this.getCached(refreshToken);
      if (cachedAfterLock) {
        this.logger.log({ event: 'refresh.cache_hit_after_lock', token_prefix: refreshToken.slice(0, 6) });
        return cachedAfterLock;
      }

      // 4. Chama GoTrue
      this.logger.log({ event: 'refresh.calling_gotrue', token_prefix: refreshToken.slice(0, 6) });
      const pair = this.goTrue.exchange(refreshToken);

      // 5. Armazena resultado
      await this.redis.set(cacheKey(refreshToken), JSON.stringify(pair), 'PX', LOCK_TTL_MS);

      this.logger.log({ event: 'refresh.success', token_prefix: refreshToken.slice(0, 6) });
      return pair;
    } catch (err) {
      if (err instanceof GoTrueError) {
        this.logger.warn({
          event: 'refresh.gotrue_error',
          code: err.code,
          token_prefix: refreshToken.slice(0, 6),
        });
        throw Object.assign(new Error(err.code), { status: 400, code: err.code });
      }
      throw err;
    } finally {
      await this.releaseLock(lKey, fence);
    }
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private async getCached(token: string): Promise<TokenPair | null> {
    const raw = await this.redis.get(cacheKey(token));
    return raw ? (JSON.parse(raw) as TokenPair) : null;
  }

  private async acquireLock(key: string, fence: string): Promise<boolean> {
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (Date.now() < deadline) {
      const ok = await this.redis.set(key, fence, 'PX', LOCK_TTL_MS, 'NX');
      if (ok === 'OK') return true;
      await poll();
    }
    return false;
  }

  private async releaseLock(key: string, fence: string): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, 1, key, fence);
  }
}
