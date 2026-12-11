import { randomBytes } from 'node:crypto';

/**
 * A new public video id: 8 random bytes written in base64url, which gives 11
 * URL-safe characters (`A-Z`, `a-z`, `0-9`, `-` and `_`). Uniqueness is
 * enforced by the database, not here.
 */
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
