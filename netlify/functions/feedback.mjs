// Emails what the testers write at https://starfallrising.com/feedback/, a
// static page (GitHub Pages) that cannot send anything itself.
//
// Settings of the Netlify project, never in this public repo:
//   RESEND_API_KEY  key of the Resend account
//   FEEDBACK_TO     inbox that gets the messages
//   FEEDBACK_FROM   sender, on a domain verified in Resend
// Optional:
//   TURNSTILE_SECRET_KEY  turns on the Cloudflare Turnstile check. Only after
//                         TURNSTILE_SITE_KEY is live on the page (README.md).
//
// The answers never include the inbox, nor what Resend says (its errors can
// quote it). Nothing is sent to the tester: a confirmation would let anyone
// mail third parties from here, and would carry our address.

import { createHmac } from 'node:crypto';
import { getStore } from '@netlify/blobs';

const ALLOWED_ORIGIN = 'https://starfallrising.com';
const MAX_MESSAGE = 5000;
const MIN_ELAPSED_MS = 2000; // nobody fills in the form faster

const HOUR_MS = 60 * 60 * 1000;
const MAX_PER_HOUR = 10; // per IP; a keen tester can report several things in a row

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
// One prefix for every reason, so a single mail filter catches them all.
const SPAM_PREFIX = '[Posible spam] ';

// The same values as the page's #category (test/feedback.test.mjs).
export const CATEGORIES = {
  bug: 'Fallo',
  difficulty: 'Dificultad',
  idea: 'Idea',
  other: 'Otro',
};

const oneLine = (value, max) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

// The usual spam is "write to me on WhatsApp/MAX +7…": an international phone
// AND a messaging app. Neither counts alone, and MAX only in capitals: players
// write "max level".
export function looksLikeSpam(text) {
  const phone = /(?:\+|\b00)\d(?:[\s().-]*\d){7,14}/.test(text);
  const messenger =
    /whats\s?app|telegram|viber|wa\.me|t\.me\/|ватсап|вотсап|телеграм|вайбер/i.test(text) || /\bMAX\b/.test(text);
  return phone && messenger;
}

// 'off': not configured. 'human': Cloudflare vouches for the visitor.
// 'rejected': the token is forged, expired or reused. 'unverified': no token,
// or no answer from Cloudflare. That is not a rejection: some Spanish carriers
// block Cloudflare during football matches, so real people arrive like this.
async function verifyTurnstile(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return 'off';
  if (typeof token !== 'string' || !token || token.length > 2048) return 'unverified';
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, ...(ip && { remoteip: ip }) }),
      signal: AbortSignal.timeout(4000),
    });
    const result = await res.json();
    if (result.success === true) return 'human';
    const codes = result['error-codes'] || [];
    console.warn('feedback: Turnstile said', codes.join(','));
    // Any other code (a wrong secret, an outage) is our problem, not theirs.
    return codes.some((c) => c === 'invalid-input-response' || c === 'timeout-or-duplicate')
      ? 'rejected'
      : 'unverified';
  } catch (err) {
    console.error('feedback: Turnstile unreachable', err);
    return 'unverified';
  }
}

// Netlify's own `config.rateLimit` let every request through when tried
// (2026-12-29), hence this count. The IP itself is not stored: the key is a
// keyed hash of it and the hour, so visits cannot be linked across hours.
async function withinLimit(ip, secret) {
  if (!ip) return true;
  try {
    const hour = Math.floor(Date.now() / HOUR_MS);
    const key = createHmac('sha256', secret).update(`${hour}:${ip}`).digest('hex');
    const store = getStore({ name: 'feedback-rate-limit', consistency: 'strong' });
    const count = ((await store.get(key, { type: 'json' })) || 0) + 1;
    await store.setJSON(key, count);
    return count <= MAX_PER_HOUR;
  } catch (err) {
    // An outage of the store must not keep people from writing.
    console.error('feedback: rate limit', err);
    return true;
  }
}

export default async (req, context) => {
  const headers = {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
  const answer = (status, error) =>
    Response.json(error ? { ok: false, error } : { ok: true }, { status, headers });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return answer(405, 'method_not_allowed');
  if (req.headers.get('origin') !== ALLOWED_ORIGIN) return answer(403, 'forbidden');

  let data;
  try {
    data = await req.json();
  } catch {
    data = null;
  }
  if (!data || typeof data !== 'object') return answer(400, 'invalid_json');

  // Bots get a plain "ok", so they learn nothing.
  if (data.website || !(Number(data.elapsed) >= MIN_ELAPSED_MS)) return answer(200);

  if (!Object.hasOwn(CATEGORIES, data.category)) return answer(400, 'invalid_category');
  const message = typeof data.message === 'string' ? data.message.trim() : '';
  if (!message || message.length > MAX_MESSAGE) return answer(400, 'invalid_message');
  const email = typeof data.email === 'string' ? data.email.trim() : '';
  if (email && (email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email))) {
    return answer(400, 'invalid_email');
  }

  const key = process.env.RESEND_API_KEY;
  const to = process.env.FEEDBACK_TO;
  const from = process.env.FEEDBACK_FROM;
  if (!key || !to || !from) {
    console.error('feedback: missing RESEND_API_KEY, FEEDBACK_TO or FEEDBACK_FROM');
    return answer(500, 'not_configured');
  }

  const ip = context?.ip;
  if (!(await withinLimit(ip, key))) return answer(429, 'rate_limited');
  const human = await verifyTurnstile(data.turnstileToken, ip);
  if (human === 'rejected') return answer(403, 'verification_failed');

  // Doubtful messages are delivered too, only labelled: a wrong guess must
  // never cost us a real one.
  const device = oneLine(data.device, 200);
  const reasons = [];
  if (human === 'unverified') reasons.push('sin verificación anti-bots');
  if (looksLikeSpam(`${message}\n${device}`)) reasons.push('teléfono junto a una app de mensajería');

  const label = CATEGORIES[data.category];
  const text = [
    message,
    '',
    '--',
    ...(reasons.length ? [`Posible spam: ${reasons.join('; ')}`] : []),
    `Tipo: ${label}`,
    `Móvil y versión: ${device || 'no lo dice'}`,
    `Idioma de la página: ${oneLine(data.lang, 10) || '?'}`,
    `Email: ${email || 'no lo deja'}`,
  ].join('\n');

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to,
        subject: `${reasons.length ? SPAM_PREFIX : ''}[Starfall Rising] ${label}: ${oneLine(message, 60)}`,
        text,
        ...(email && { reply_to: email }),
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      console.error('feedback: Resend answered', res.status, await res.text());
      return answer(502, 'send_failed');
    }
  } catch (err) {
    console.error('feedback: Resend unreachable', err);
    return answer(502, 'send_failed');
  }
  return answer(200);
};

export const config = { path: '/api/feedback' };
