// Emails what the testers write at https://starfallrising.com/feedback/, a
// static page (GitHub Pages) that cannot send anything itself.
//
// Settings of the Netlify project, never in this public repo:
//   RESEND_API_KEY  key of the Resend account
//   FEEDBACK_TO     inbox that gets the messages
//   FEEDBACK_FROM   sender, on a domain verified in Resend
//
// The answers never include the inbox, nor what Resend says (its errors can
// quote it). Nothing is sent to the tester: a confirmation would let anyone
// mail third parties from here, and would carry our address.

const ALLOWED_ORIGIN = 'https://starfallrising.com';
const MAX_MESSAGE = 5000;
const MIN_ELAPSED_MS = 2000; // nobody fills in the form faster

// The same values as the page's #category (test/feedback.test.mjs).
export const CATEGORIES = {
  bug: 'Fallo',
  difficulty: 'Dificultad',
  idea: 'Idea',
  other: 'Otro',
};

const oneLine = (value, max) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export default async (req) => {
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

  const label = CATEGORIES[data.category];
  const text = [
    message,
    '',
    '--',
    `Tipo: ${label}`,
    `Móvil y versión: ${oneLine(data.device, 200) || 'no lo dice'}`,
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
        subject: `[Starfall Rising] ${label}: ${oneLine(message, 60)}`,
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

export const config = {
  path: '/api/feedback',
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
