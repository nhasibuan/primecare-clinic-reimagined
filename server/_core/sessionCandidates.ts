/**
 * Session-token candidate order for `sdk.authenticateRequest`.
 *
 * Kept as a pure function so the login-loop regression (a stale plain cookie
 * shadowing a valid `__Host-` cookie) is covered by a unit test without
 * spinning up Express, the database or JWT signing.
 *
 * Preference: `__Host-` cookie → plain cookie → Bearer header. The Bearer
 * header is only considered when no cookie was sent at all, matching the
 * preview/iframe fallback semantics.
 */
export function sessionTokenCandidates(input: {
  hostCookie?: string;
  plainCookie?: string;
  authorization?: string;
}): string[] {
  const candidates: string[] = [];
  if (input.hostCookie) candidates.push(input.hostCookie);
  if (input.plainCookie) candidates.push(input.plainCookie);

  const header = input.authorization;
  if (candidates.length === 0 && header?.startsWith("Bearer ")) {
    candidates.push(header.slice("Bearer ".length));
  }

  return candidates;
}
