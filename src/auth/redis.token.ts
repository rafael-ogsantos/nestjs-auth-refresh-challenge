/**
 * Token de injeção para o cliente Redis.
 * Permite substituir por ioredis-mock nos testes sem alterar o AuthService.
 */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');
