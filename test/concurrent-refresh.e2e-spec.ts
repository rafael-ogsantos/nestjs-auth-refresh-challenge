/**
 * concurrent-refresh.e2e-spec.ts
 *
 * Objetivo desta suite: confirmar ou refutar a hipótese de race condition.
 *
 * Estrutura em duas partes:
 *
 *   PARTE 1 — Reprodução do problema
 *     Chama o simulador diretamente (sem camada de proteção).
 *     Demonstra que duas chamadas concorrentes com o mesmo refresh token
 *     — com reuseIntervalMs = 0 — resultam em sessão inválida para um dos lados.
 *
 *   PARTE 2 — (reservada para a próxima etapa)
 *     Chamará o AuthService com proteção single-flight.
 *     Demonstrará que ambas as chamadas recebem um token válido.
 */

import { GoTrueMockModule } from '../src/auth/gotrue-simulator/gotrue-mock.module';
import { GoTrueError, GoTrueSimulator } from '../src/auth/gotrue-simulator/gotrue-simulator.service';
import { Test, TestingModule } from '@nestjs/testing';

const USER_ID = 'user-abc';
const SESSION_ID = 'session-xyz';
const INITIAL_TOKEN = 'initial-refresh-token';

describe('Race condition hypothesis', () => {
  let simulator: GoTrueSimulator;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [GoTrueMockModule],
    }).compile();

    simulator = module.get(GoTrueSimulator);
    // reuseIntervalMs = 0 (default): qualquer segundo uso é rejeitado imediatamente.
    simulator.seedToken(INITIAL_TOKEN, USER_ID, SESSION_ID);
  });

  afterEach(() => simulator.reset());

  // ── PARTE 1: Reprodução do problema ────────────────────────────────────────

  describe('PARTE 1 — Sem proteção (chamada direta ao simulador)', () => {
    it('requisição sequencial funciona normalmente', () => {
      const pair = simulator.exchange(INITIAL_TOKEN);

      expect(pair.access_token).toBeDefined();
      expect(pair.refresh_token).not.toBe(INITIAL_TOKEN); // token foi rotacionado
    });

    it('REPRODUZ O PROBLEMA: duas chamadas concorrentes com o mesmo token — uma delas invalida a sessão', async () => {
      // Simula duas abas/dispositivos disparando exchange ao mesmo tempo
      // com o mesmo refresh token ainda não rotacionado.
      const [result1, result2] = await Promise.allSettled([
        Promise.resolve().then(() => simulator.exchange(INITIAL_TOKEN)),
        Promise.resolve().then(() => simulator.exchange(INITIAL_TOKEN)),
      ]);

      const successes = [result1, result2].filter((r) => r.status === 'fulfilled');
      const failures = [result1, result2].filter((r) => r.status === 'rejected');

      // Com reuseIntervalMs = 0, exatamente uma chamada tem sucesso e a outra falha.
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      // A falha é refresh_token_already_used — o mesmo código que o GoTrue real
      // retorna antes de terminar a sessão (LogoutSession / RevokeTokenFamily).
      const failure = failures[0] as PromiseRejectedResult;
      expect(failure.reason).toBeInstanceOf(GoTrueError);
      expect(failure.reason.code).toBe('refresh_token_already_used');

      // O token vencedor emitiu um novo par válido.
      const success = successes[0] as PromiseFulfilledResult<ReturnType<GoTrueSimulator['exchange']>>;
      expect(success.value.refresh_token).not.toBe(INITIAL_TOKEN);
      expect(success.value.access_token).toBeDefined();
    });

    it('com reuseIntervalMs generoso, a segunda chamada recebe o mesmo par (reuse window do GoTrue)', async () => {
      // Demonstra que o comportamento muda quando a janela de tolerância está ativa —
      // base para entender por que a mitigação precisa estar no cliente/proxy,
      // não apenas confiar na janela do GoTrue.
      simulator.setReuseInterval(5_000);

      const [result1, result2] = await Promise.allSettled([
        Promise.resolve().then(() => simulator.exchange(INITIAL_TOKEN)),
        Promise.resolve().then(() => simulator.exchange(INITIAL_TOKEN)),
      ]);

      // Com janela ativa, ambas retornam com sucesso.
      expect(result1.status).toBe('fulfilled');
      expect(result2.status).toBe('fulfilled');

      const pair1 = (result1 as PromiseFulfilledResult<TokenPair>).value;
      const pair2 = (result2 as PromiseFulfilledResult<TokenPair>).value;

      // Ambas retornam o mesmo refresh_token (o successor) — sessão sobrevive.
      expect(pair1.refresh_token).toBe(pair2.refresh_token);
    });
  });

  // ── PARTE 2: Mitigação (será implementada na próxima etapa) ────────────────

  describe('PARTE 2 — Com proteção single-flight (AuthService)', () => {
    it.todo('ambas as chamadas concorrentes retornam o mesmo par válido');
    it.todo('o simulador é chamado exatamente uma vez para o mesmo token');
  });
});

// Alias local para tipagem no teste
type TokenPair = ReturnType<GoTrueSimulator['exchange']>;
