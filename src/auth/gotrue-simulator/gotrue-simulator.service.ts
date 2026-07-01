import { Injectable } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { randomBytes } from 'crypto';

// Shared between the simulator and the JWT guard — same secret, same issuer.
export const JWT_SECRET = 'shared-signing-secret';
export const JWT_ISSUER = 'gotrue-simulator';

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

interface TokenRecord {
  userId: string;
  sessionId: string;
  usedAt: Date | null;
  /** Token that replaced this one on first use. */
  successor: string | null;
}

export class GoTrueError extends Error {
  constructor(
    public readonly code: 'refresh_token_not_found' | 'refresh_token_already_used',
    public readonly status: 400,
  ) {
    super(code);
  }
}

/**
 * GoTrueSimulator
 *
 * Implements the minimal GoTrue behavior needed to reproduce the race condition:
 *
 *   1. Rotation: each refresh token can be used exactly once.
 *      On first use it is marked as consumed and a new pair is issued.
 *
 *   2. Reuse window (reuseIntervalMs): if the same already-used token
 *      arrives again within the window, the successor is returned instead
 *      of an error. This mirrors GoTrue's "fail-to-save" exception.
 *      Source: supabase/auth · internal/tokens/service.go · RefreshTokenGrant
 *
 *   3. Outside the window: returns `refresh_token_already_used`.
 *      In the real GoTrue this triggers session termination (RevokeTokenFamily
 *      for v1 tokens, LogoutSession for v2). Here we surface only the
 *      observable effect — the 400 that causes the client to be logged out.
 *
 * What is intentionally absent:
 *   - GoTrue's own 5-second retry loop (our NestJS layer will handle this).
 *   - Cascade revocation details (v1 family tree vs v2 LogoutSession).
 *   - Counter-based HMAC tokens.
 */
@Injectable()
export class GoTrueSimulator {
  /** Set to 0 to make the race condition deterministic in tests. */
  private reuseIntervalMs = 0;

  private readonly store = new Map<string, TokenRecord>();

  // ── Test helpers ──────────────────────────────────────────────────────────

  seedToken(refreshToken: string, userId: string, sessionId: string): void {
    this.store.set(refreshToken, { userId, sessionId, usedAt: null, successor: null });
  }

  setReuseInterval(ms: number): void {
    this.reuseIntervalMs = ms;
  }

  reset(): void {
    this.store.clear();
    this.reuseIntervalMs = 0;
  }

  // ── Core exchange ─────────────────────────────────────────────────────────

  exchange(refreshToken: string): TokenPair {
    const record = this.store.get(refreshToken);

    if (!record) {
      throw new GoTrueError('refresh_token_not_found', 400);
    }

    if (record.usedAt !== null) {
      const elapsed = Date.now() - record.usedAt.getTime();

      if (elapsed < this.reuseIntervalMs && record.successor) {
        // Within reuse window: return the already-issued successor.
        return this.buildPair(record.successor, record.userId, record.sessionId);
      }

      // Outside the window: this is the event that causes logout.
      throw new GoTrueError('refresh_token_already_used', 400);
    }

    // First use: rotate.
    const next = randomBytes(18).toString('base64url');
    record.usedAt = new Date();
    record.successor = next;
    this.store.set(next, { userId: record.userId, sessionId: record.sessionId, usedAt: null, successor: null });

    return this.buildPair(next, record.userId, record.sessionId);
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private buildPair(refreshToken: string, userId: string, sessionId: string): TokenPair {
    const access_token = jwt.sign(
      { sub: userId, session_id: sessionId, role: 'authenticated' },
      JWT_SECRET,
      { expiresIn: 3600, issuer: JWT_ISSUER },
    );
    return { access_token, refresh_token: refreshToken, expires_in: 3600 };
  }
}
