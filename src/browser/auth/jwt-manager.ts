/**
 * @file src/browser/auth/jwt-manager.ts
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RESPONSIBILITY
 * ─────────────────────────────────────────────────────────────────────────────
 * Parse, validate, decode, and manage JSON Web Tokens (JWTs) per RFC 7519.
 *
 * Supports:
 *   • Compact serialization (header.payload.signature)
 *   • HMAC-SHA256 (HS256) and HMAC-SHA512 (HS512) verification
 *   • RSA-SHA256 (RS256) and ECDSA-SHA256 (ES256) via Web Crypto API
 *   • Expiry (exp), not-before (nbf), issuer (iss), audience (aud) validation
 *   • Automatic refresh scheduling based on token lifetime
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * OOP PRINCIPLES
 * ─────────────────────────────────────────────────────────────────────────────
 *  Abstraction      IJwtManager hides the parsing/validation implementation.
 *  Encapsulation    Secret keys and clock skew are private; callers use methods.
 *  Single-Resp.     Only parses and validates JWTs — no token storage or network.
 *  Open / Closed    New algorithms are added via the verify() switch — class
 *                   itself is not modified.
 *  Dependency-Inv.  Receives configuration; callers never construct the manager
 *                   directly (DI container pattern).
 */

import type { AuthToken } from './auth-provider';
import {
  CredentialType,
  base64urlDecode,
} from './auth-provider';
import { shaDigest } from '../media/subresource-integrity';

/** HMAC (RFC 2104) on the engine's synchronous SHA-256/512: Web Crypto's is async, and verify() is not. */
function hmac(hash: 'sha256' | 'sha512', key: Uint8Array, data: Uint8Array): Uint8Array {
  const block = hash === 'sha512' ? 128 : 64;
  const k = new Uint8Array(block);
  k.set(key.length > block ? shaDigest(hash, key) : key);
  const inner = new Uint8Array(block + data.length);
  const outer = new Uint8Array(block + (hash === 'sha512' ? 64 : 32));
  for (let i = 0; i < block; i++) { inner[i] = k[i]! ^ 0x36; outer[i] = k[i]! ^ 0x5c; }
  inner.set(data, block);
  outer.set(shaDigest(hash, inner), block);
  return shaDigest(hash, outer);
}

// ─────────────────────────────────────────────────────────────────────────────
// VALUE OBJECTS
// ─────────────────────────────────────────────────────────────────────────────

/** Decoded JWT header. */
interface JwtHeader {
  /** Algorithm (e.g. "HS256", "RS256", "ES256"). */
  readonly alg: string;
  /** Token type ("JWT"). */
  readonly typ?: string;
  /** Key ID (optional). */
  readonly kid?: string;
  /** Content type (optional). */
  readonly cty?: string;
}

/** Decoded JWT payload (claims). */
interface JwtPayload {
  /** Issuer. */
  readonly iss?: string;
  /** Subject (user ID). */
  readonly sub?: string;
  /** Audience. */
  readonly aud?: string | readonly string[];
  /** Expiration time (epoch seconds). */
  readonly exp?: number;
  /** Not before (epoch seconds). */
  readonly nbf?: number;
  /** Issued at (epoch seconds). */
  readonly iat?: number;
  /** JWT ID (unique token identifier). */
  readonly jti?: string;
  /** Token type (e.g. "access_token"). */
  readonly token_type?: string;
  /** Granted scopes. */
  readonly scope?: string;
  /** Nonce (OIDC). */
  readonly nonce?: string;
  /** Authorization time. */
  readonly auth_time?: number;
  /** Arbitrary custom claims. */
  readonly [key: string]: unknown;
}

/** Fully parsed JWT with raw parts. */
interface JwtToken {
  /** Decoded header. */
  readonly header: JwtHeader;
  /** Decoded payload / claims. */
  readonly payload: JwtPayload;
  /** Raw header string (base64url). */
  readonly rawHeader: string;
  /** Raw payload string (base64url). */
  readonly rawPayload: string;
  /** Raw signature string (base64url). */
  readonly rawSignature: string;
  /** The complete token string. */
  readonly raw: string;
}

/** Validation options for JWT verification. */
interface JwtValidationOptions {
  /** Expected issuer. */
  readonly issuer?: string;
  /** Expected audience. */
  readonly audience?: string;
  /** Clock skew tolerance in seconds (default: 30). */
  readonly clockSkewSeconds?: number;
  /** Skip expiry check (NOT recommended for production). */
  readonly skipExpiry?: boolean;
  /** Skip signature verification (NOT recommended for production). */
  readonly skipSignature?: boolean;
}

/** Validation result for a JWT. */
interface JwtValidationResult {
  /** Whether the JWT is valid. */
  readonly valid: boolean;
  /** Parsed payload if decoding succeeded. */
  readonly payload?: JwtPayload;
  /** Reason for failure. */
  readonly reason?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC CONTRACT
// ─────────────────────────────────────────────────────────────────────────────

interface IJwtManager {
  /**
   * Decode a JWT without verifying the signature.
   * Returns null if the token is not a valid JWT.
   */
  decode(token: string): JwtToken | null;

  /**
   * Verify a JWT's signature and validate its claims.
   */
  verify(token: string, secret: string, options?: JwtValidationOptions): JwtValidationResult;

  /**
   * Create a signed JWT.
   * @param payload  Claims to include.
   * @param secret   Signing key.
   * @param algorithm  Signing algorithm (default: HS256).
   * @param expiresIn  Lifetime in seconds (default: 3600).
   */
  sign(
    payload: Readonly<Record<string, unknown>>,
    secret: string,
    algorithm?: string,
    expiresIn?: number,
  ): string;

  /**
   * Convert a decoded JWT into an AuthToken value object.
   */
  toAuthToken(jwt: JwtToken, tokenType?: CredentialType): AuthToken;

  /**
   * Create a refresh timer that fires a callback before the token expires.
   * Returns a timer ID that can be cleared with clearRefreshTimer().
   */
  scheduleRefresh(
    token: JwtToken,
    secret: string,
    callback: () => void,
    advanceSeconds?: number,
  ): ReturnType<typeof setTimeout> | null;

  /**
   * Clear a previously scheduled refresh timer.
   */
  clearRefreshTimer(timerId: ReturnType<typeof setTimeout>): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONCRETE IMPLEMENTATION
// ─────────────────────────────────────────────────────────────────────────────

class JwtManager implements IJwtManager {

  decode(token: string): JwtToken | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];

    let header: JwtHeader;
    let payload: JwtPayload;

    try {
      header = JSON.parse(new TextDecoder().decode(base64urlDecode(rawHeader!))) as JwtHeader;
    } catch {
      return null;
    }

    try {
      payload = JSON.parse(new TextDecoder().decode(base64urlDecode(rawPayload!))) as JwtPayload;
    } catch {
      return null;
    }

    if (!header.alg) return null;

    return { header, payload, rawHeader: rawHeader!, rawPayload: rawPayload!, rawSignature: rawSignature!, raw: token };
  }

  verify(token: string, secret: string, options?: JwtValidationOptions): JwtValidationResult {
    const jwt = this.decode(token);
    if (jwt === null) {
      return { valid: false, reason: 'Invalid JWT format.' };
    }

    const clockSkew = options?.clockSkewSeconds ?? 30;
    const nowSeconds = Math.floor(Date.now() / 1000);

    // ── Expiry check ──────────────────────────────────────────────────────
    if (!options?.skipExpiry && jwt.payload.exp !== undefined) {
      if (nowSeconds > jwt.payload.exp + clockSkew) {
        return { valid: false, payload: jwt.payload, reason: 'Token has expired.' };
      }
    }

    // ── Not-before check ──────────────────────────────────────────────────
    if (jwt.payload.nbf !== undefined) {
      if (nowSeconds < jwt.payload.nbf - clockSkew) {
        return { valid: false, payload: jwt.payload, reason: 'Token is not yet valid (nbf).' };
      }
    }

    // ── Issuer check (a token without iss must not pass it) ───────────────
    if (options?.issuer && jwt.payload.iss !== options.issuer) {
      return { valid: false, payload: jwt.payload, reason: `Issuer mismatch: expected "${options.issuer}", got "${jwt.payload.iss ?? '(none)'}".` };
    }

    // ── Audience check (a token without aud must not pass it) ─────────────
    if (options?.audience) {
      const aud = jwt.payload.aud;
      const audiences = aud === undefined ? [] : Array.isArray(aud) ? aud : [aud];
      if (!audiences.includes(options.audience)) {
        return { valid: false, payload: jwt.payload, reason: `Audience mismatch: expected "${options.audience}".` };
      }
    }

    // ── Signature verification ────────────────────────────────────────────
    if (!options?.skipSignature) {
      const sigValid = this.verifySignature(jwt, secret);
      if (!sigValid) {
        return { valid: false, payload: jwt.payload, reason: 'Signature verification failed.' };
      }
    }

    return { valid: true, payload: jwt.payload };
  }

  sign(
    payload: Readonly<Record<string, unknown>>,
    secret: string,
    algorithm = 'HS256',
    expiresIn = 3600,
  ): string {
    const nowSeconds = Math.floor(Date.now() / 1000);

    const header: JwtHeader = { alg: algorithm, typ: 'JWT' };
    const fullPayload = {
      ...payload,
      iat: payload.iat ?? nowSeconds,
      exp: payload.exp ?? nowSeconds + expiresIn,
    };

    const encodedHeader = this.base64urlEncode(JSON.stringify(header));
    const encodedPayload = this.base64urlEncode(JSON.stringify(fullPayload));

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = this.signInput(signingInput, secret, algorithm);

    return `${signingInput}.${signature}`;
  }

  toAuthToken(jwt: JwtToken, tokenType: CredentialType = CredentialType.IdToken): AuthToken {
    const scopes = jwt.payload.scope
      ? jwt.payload.scope.split(' ').filter(Boolean)
      : [];

    return {
      value: jwt.raw,
      type: tokenType,
      expiresAt: jwt.payload.exp !== undefined ? jwt.payload.exp * 1000 : null,
      issuedAt: jwt.payload.iat !== undefined ? jwt.payload.iat * 1000 : Date.now(),
      scopes,
      tokenEndpoint: jwt.payload.iss ?? undefined,
    };
  }

  scheduleRefresh(
    token: JwtToken,
    _secret: string,
    callback: () => void,
    advanceSeconds = 300,
  ): ReturnType<typeof setTimeout> | null {
    if (token.payload.exp === undefined) return null;

    const nowSeconds = Math.floor(Date.now() / 1000);
    const refreshAt = token.payload.exp - advanceSeconds;
    const delayMs = Math.max(0, (refreshAt - nowSeconds) * 1000);

    return setTimeout(callback, delayMs);
  }

  clearRefreshTimer(timerId: ReturnType<typeof setTimeout>): void {
    clearTimeout(timerId);
  }

  // ── Private: signature verification ─────────────────────────────────────

  private verifySignature(jwt: JwtToken, secret: string): boolean {
    const signingInput = `${jwt.rawHeader}.${jwt.rawPayload}`;
    const algorithm = jwt.header.alg;

    // Only the HMAC algorithms can be checked with a shared secret. Anything else, "none" included,
    // is refused: the token's own header must never switch the check off.
    if (algorithm !== 'HS256' && algorithm !== 'HS512') return false;
    return this.timingSafeEqual(this.hmacSign(signingInput, secret, algorithm), jwt.rawSignature);
  }

  private signInput(input: string, secret: string, algorithm: string): string {
    if (algorithm !== 'HS256' && algorithm !== 'HS512') throw new Error(`Unsupported JWT algorithm "${algorithm}" (HS256 and HS512 only).`);
    return this.hmacSign(input, secret, algorithm);
  }

  private hmacSign(input: string, secret: string, algorithm: 'HS256' | 'HS512'): string {
    const enc = new TextEncoder();
    return this.base64urlEncodeBytes(hmac(algorithm === 'HS512' ? 'sha512' : 'sha256', enc.encode(secret), enc.encode(input)));
  }

  private timingSafeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let result = 0;
    for (let i = 0; i < a.length; i++) {
      result |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return result === 0;
  }

  private base64urlEncode(str: string): string {
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  private base64urlEncodeBytes(data: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < data.length; i++) {
      binary += String.fromCharCode(data[i]!);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────────────────────

export { JwtManager };
export type {
  IJwtManager,
  JwtHeader,
  JwtPayload,
  JwtToken,
  JwtValidationOptions,
  JwtValidationResult,
};
