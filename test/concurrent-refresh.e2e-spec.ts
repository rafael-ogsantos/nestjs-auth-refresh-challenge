/**
 * concurrent-refresh.e2e-spec.ts
 *
 * Suite dividida em três partes:
 *
 *   PARTE 1 — Reprodução do problema
 *     Chama o GoTrueSimulator diretamente, sem proteção.
 *     Confirma a hipótese: reuseIntervalMs=0 + chamadas concorrentes = logout.
 *
 *   PARTE 2 — Mitigação com Redis distributed lock
 *     Chama o AuthService (com lock + cache re-check).
 *     Prova que ambas as chamadas recebem um par válido e o simulador
 *     é acionado exatamente uma vez.
 *
 *   PARTE 3 — JwtGuard
 *     Valida assinatura, expiração e tolerância a clock skew.
 */

import { Test, TestingModule } from '@nestjs/testing';
import RedisMock from 'ioredis-mock';
import * as jwt from 'jsonwebtoken';

import { GoTrueSimulator, GoTrueError, JWT_SECRET, JWT_ISSUER } from '../src/gotrue-simulator/gotrue-simulator.service';
import { GoTrueSimulatorModule } from '../src/gotrue-simulator/gotrue-simulator.module';
import { AuthService } from '../src/auth/auth.service';
import { AuthModule } from '../src/auth/auth.module';
import { REDIS_CLIENT } from '../src/auth/redis.token';
import { JwtGuard } from '../src/auth/guards/jwt.guard';
import { ExecutionContext } from '@nestjs/common';

const USER_ID     = 'user-abc';
const SESSION_ID  = 'session-xyz';
const INIT_TOKEN  = 'initial-refresh-token';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeContext(authHeader: string): ExecutionContext {
  const req = { headers: { authorization: authHeader }, path: '/auth/me' };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function signToken(overrides: jwt.SignOptions & Record<string, unknown> = {}): string {
  const { expiresIn = 3600, ...rest } = overrides;
  return jwt.sign(
    { sub: USER_ID, session_id: SESSION_ID, role: 'authenticated', ...rest },
    JWT_SECRET,
    { expiresIn: expiresIn as number, issuer: JWT_ISSUER },
  );
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('Race condition hypothesis + mitigation', () => {

  // ── PARTE 1: Reprodução do problema ──────────────────────────────────────

  describe('PARTE 1 — Sem proteção (GoTrueSimulator direto)', () => {
    let simulator: GoTrueSimulator;

    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        imports: [GoTrueSimulatorModule],
      }).compile();

      simulator = module.get(GoTrueSimulator);
      simulator.seedToken(INIT_TOKEN, USER_ID, SESSION_ID);
    });

    afterEach(() => simulator.reset());

    it('requisição sequencial funciona normalmente', () => {
      const pair = simulator.exchange(INIT_TOKEN);
      expect(pair.refresh_token).not.toBe(INIT_TOKEN);
      expect(pair.access_token).toBeDefined();
    });

    it('REPRODUZ O PROBLEMA: duas chamadas concorrentes invalidam a sessão de um dos lados', async () => {
      const [r1, r2] = await Promise.allSettled([
        Promise.resolve().then(() => simulator.exchange(INIT_TOKEN)),
        Promise.resolve().then(() => simulator.exchange(INIT_TOKEN)),
      ]);

      const successes = [r1, r2].filter((r) => r.status === 'fulfilled');
      const failures  = [r1, r2].filter((r) => r.status === 'rejected');

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      const failure = failures[0] as PromiseRejectedResult;
      expect(failure.reason).toBeInstanceOf(GoTrueError);
      expect(failure.reason.code).toBe('refresh_token_already_used');
    });

    it('com reuseIntervalMs ativo, ambas as chamadas recebem o mesmo par (janela GoTrue)', async () => {
      simulator.setReuseInterval(5_000);

      const [r1, r2] = await Promise.allSettled([
        Promise.resolve().then(() => simulator.exchange(INIT_TOKEN)),
        Promise.resolve().then(() => simulator.exchange(INIT_TOKEN)),
      ]);

      expect(r1.status).toBe('fulfilled');
      expect(r2.status).toBe('fulfilled');
      const t1 = (r1 as PromiseFulfilledResult<any>).value.refresh_token;
      const t2 = (r2 as PromiseFulfilledResult<any>).value.refresh_token;
      expect(t1).toBe(t2);
    });
  });

  // ── PARTE 2: Mitigação com Redis lock ─────────────────────────────────────

  describe('PARTE 2 — Com Redis distributed lock (AuthService)', () => {
    let authService: AuthService;
    let simulator: GoTrueSimulator;
    let redisMock: InstanceType<typeof RedisMock>;

    beforeEach(async () => {
      redisMock = new RedisMock();

      const module: TestingModule = await Test.createTestingModule({
        imports: [AuthModule],
      })
        .overrideProvider(REDIS_CLIENT)
        .useValue(redisMock)
        .compile();

      authService = module.get(AuthService);
      simulator   = module.get(GoTrueSimulator);
      simulator.seedToken(INIT_TOKEN, USER_ID, SESSION_ID);
    });

    afterEach(() => {
      simulator.reset();
      redisMock.flushall();
    });

    it('PROVA DA MITIGAÇÃO: duas chamadas concorrentes recebem o mesmo par válido', async () => {
      const [r1, r2] = await Promise.allSettled([
        authService.refresh(INIT_TOKEN),
        authService.refresh(INIT_TOKEN),
      ]);

      // Ambas devem ter sucesso — nenhuma deve ser deslogada.
      expect(r1.status).toBe('fulfilled');
      expect(r2.status).toBe('fulfilled');

      const pair1 = (r1 as PromiseFulfilledResult<any>).value;
      const pair2 = (r2 as PromiseFulfilledResult<any>).value;

      // Ambas recebem o mesmo novo par — sessão única e consistente.
      expect(pair1.refresh_token).toBe(pair2.refresh_token);
      expect(pair1.access_token).toBe(pair2.access_token);
      expect(pair1.refresh_token).not.toBe(INIT_TOKEN);
    });

    it('o GoTrueSimulator é chamado exatamente uma vez para o mesmo token', async () => {
      const spy = jest.spyOn(simulator, 'exchange');

      await Promise.all([
        authService.refresh(INIT_TOKEN),
        authService.refresh(INIT_TOKEN),
      ]);

      // O lock + cache re-check garante que apenas uma das chamadas
      // chegou ao GoTrue. A outra encontrou o resultado no cache.
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('tokens distintos para usuários distintos não interferem entre si', async () => {
      const TOKEN_B = 'other-user-token';
      simulator.seedToken(TOKEN_B, 'user-def', 'session-uvw');

      const [r1, r2] = await Promise.allSettled([
        authService.refresh(INIT_TOKEN),
        authService.refresh(TOKEN_B),
      ]);

      expect(r1.status).toBe('fulfilled');
      expect(r2.status).toBe('fulfilled');
      const p1 = (r1 as PromiseFulfilledResult<any>).value;
      const p2 = (r2 as PromiseFulfilledResult<any>).value;
      // Pares distintos — locks são independentes por token.
      expect(p1.refresh_token).not.toBe(p2.refresh_token);
    });

    it('token inválido retorna erro sem adquirir lock', async () => {
      await expect(authService.refresh('token-inexistente')).rejects.toMatchObject({
        message: 'refresh_token_not_found',
      });
    });
  });

  // ── PARTE 3: JwtGuard ─────────────────────────────────────────────────────

  describe('PARTE 3 — JwtGuard', () => {
    let guard: JwtGuard;

    beforeEach(() => {
      guard = new JwtGuard();
    });

    it('aceita um JWT válido e popula req.user', () => {
      const token = signToken();
      const ctx = makeContext(`Bearer ${token}`);
      expect(guard.canActivate(ctx)).toBe(true);
      const req = ctx.switchToHttp().getRequest<any>();
      expect(req.user.userId).toBe(USER_ID);
      expect(req.user.sessionId).toBe(SESSION_ID);
    });

    it('rejeita requisição sem Authorization header', () => {
      const ctx = makeContext('');
      expect(() => guard.canActivate(ctx)).toThrow('missing_token');
    });

    it('rejeita JWT com assinatura inválida', () => {
      const token = jwt.sign({ sub: USER_ID }, 'wrong-secret', { expiresIn: 3600 });
      const ctx = makeContext(`Bearer ${token}`);
      expect(() => guard.canActivate(ctx)).toThrow('token_invalid');
    });

    it('rejeita JWT expirado além da tolerância de clock skew', () => {
      // Emite um token expirado há 60s — além dos 30s de tolerância.
      const token = signToken({ expiresIn: -60 });
      const ctx = makeContext(`Bearer ${token}`);
      expect(() => guard.canActivate(ctx)).toThrow('token_expired');
    });

    it('aceita JWT expirado dentro da tolerância de clock skew (≤ 30s)', () => {
      // Expirado há apenas 10s — dentro da janela de tolerância.
      const token = signToken({ expiresIn: -10 });
      const ctx = makeContext(`Bearer ${token}`);
      expect(guard.canActivate(ctx)).toBe(true);
    });
  });
});
