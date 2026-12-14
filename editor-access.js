import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const sessionLifetime = 8 * 60 * 60;
const digest = (value) => createHash('sha256').update(value).digest();

export function createEditorAccess(password, secure) {
  const expected = password ? digest(password) : null;
  const sessions = new Map();
  let failed = 0;
  let resetAt = 0;
  const cookie = (token, lifetime) =>
    `jiva_editor=${token}; Max-Age=${lifetime}; Path=/api; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  const currentToken = (req) => req.headers.cookie?.match(/(?:^|;\s*)jiva_editor=([a-f0-9]{64})(?:;|$)/)?.[1];

  return {
    configured: Boolean(expected),
    allowed(req) {
      return sessions.get(currentToken(req)) > Date.now();
    },
    login(res, value) {
      const now = Date.now();
      if (!expected) return 503;
      if (now >= resetAt) {
        failed = 0;
        resetAt = now + 60_000;
      }
      if (failed >= 10) return 429;
      if (typeof value !== 'string' || !timingSafeEqual(expected, digest(value))) {
        failed++;
        return 401;
      }
      failed = 0;
      for (const [token, expiry] of sessions) {
        if (expiry <= now) sessions.delete(token);
      }
      if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
      const token = randomBytes(32).toString('hex');
      sessions.set(token, now + sessionLifetime * 1000);
      res.setHeader('Set-Cookie', cookie(token, sessionLifetime));
      return 200;
    },
    logout(req, res) {
      sessions.delete(currentToken(req));
      res.setHeader('Set-Cookie', cookie('', 0));
    },
  };
}
