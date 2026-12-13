const { put } = require('@vercel/blob');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'method_not_allowed' });
    return;
  }

  let body = req.body;
  if (!body || typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch { body = {}; }
  }
  const email = (body.email || '').trim().toLowerCase();

  if (!EMAIL_RE.test(email)) {
    res.status(400).json({ ok: false, error: 'invalid_email' });
    return;
  }

  try {
    const key = `waitlist/${Date.now()}.json`;
    await put(key, JSON.stringify({ email, at: new Date().toISOString() }), {
      access: 'public',
      addRandomSuffix: true,
      contentType: 'application/json',
    });
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('waitlist_store_failed', err && err.message);
    res.status(500).json({ ok: false, error: 'store_failed' });
  }
};
