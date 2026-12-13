const { put } = require('@vercel/blob');
const crypto = require('crypto');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LEN = 254;

// Best-effort, in-memory rate limiting. This resets on cold start and is not
// shared across concurrent instances, so it does not replace a real
// distributed limiter (e.g. Upstash/Vercel KV) for a production-scale launch.
// It still blocks simple burst/hammer abuse within a warm function instance.
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_PER_WINDOW = 5;
const hits = new Map(); // ip -> [timestamps]

function isRateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear(); // crude guard against unbounded map growth
  return arr.length > RATE_MAX_PER_WINDOW;
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket && req.socket.remoteAddress || 'unknown';
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'method_not_allowed' });
    return;
  }

  const ip = clientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({ ok: false, error: 'rate_limited' });
    return;
  }

  let body = req.body;
  if (!body || typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch { body = {}; }
  }
  const rawEmail = typeof body.email === 'string' ? body.email : '';

  if (rawEmail.length > MAX_EMAIL_LEN) {
    res.status(400).json({ ok: false, error: 'email_too_long' });
    return;
  }

  const email = rawEmail.trim().toLowerCase();

  if (!EMAIL_RE.test(email) || email.length > MAX_EMAIL_LEN) {
    res.status(400).json({ ok: false, error: 'invalid_email' });
    return;
  }

  try {
    // Key by a hash of the email, not a random suffix: a resubmission from the
    // same address overwrites its own entry instead of growing storage
    // unbounded, and the email itself never appears in the object's URL/key.
    const emailHash = crypto.createHash('sha256').update(email).digest('hex');
    const key = `waitlist/${emailHash}.json`;
    await put(key, JSON.stringify({ email, at: new Date().toISOString() }), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
      // Force the static read-write token for the private waitlist store;
      // this project also has an OIDC-connected public store, and the SDK
      // otherwise prefers OIDC when both credential types are present.
      token: process.env.BLOB_READ_WRITE_TOKEN,
    });
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('waitlist_store_failed', err && err.message);
    res.status(500).json({ ok: false, error: 'store_failed' });
  }
};
