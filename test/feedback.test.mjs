// The form (GitHub Pages) and its function (Netlify) deploy separately:
// these keep the two in step, and run the real function with Resend,
// Cloudflare and Netlify Blobs replaced. `npm test`, no install needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, test } from 'node:test';

registerHooks({
  resolve: (id, context, next) =>
    id === '@netlify/blobs'
      ? { url: 'data:text/javascript,export const getStore = () => globalThis.fakeStore', shortCircuit: true }
      : next(id, context),
});
const { default: handler, CATEGORIES, config } = await import('../netlify/functions/feedback.mjs');

const page = readFileSync(new URL('../feedback/index.html', import.meta.url), 'utf8');
const INBOX = 'inbox@example.com';
const good = { category: 'bug', message: 'It froze\non stage 3', email: 'tester@example.com', device: 'Pixel 8', lang: 'en', website: '', elapsed: 9000 };

const realFetch = globalThis.fetch;
const realError = console.error;
const realWarn = console.warn;
let sent; // to Resend
let verified; // to Cloudflare
let stored;
let resend;
let cloudflare;
beforeEach(() => {
  sent = [];
  verified = [];
  stored = new Map();
  resend = () => Response.json({ id: '1' });
  cloudflare = () => { throw new Error('unreachable'); };
  globalThis.fakeStore = {
    get: async (key) => stored.get(key) ?? null,
    setJSON: async (key, value) => { stored.set(key, value); },
  };
  delete process.env.TURNSTILE_SECRET_KEY;
  globalThis.fetch = async (url, init) => {
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      verified.push(JSON.parse(init.body));
      return cloudflare();
    }
    sent.push({ url, body: JSON.parse(init.body) });
    return resend();
  };
  console.error = console.warn = () => {};
  Object.assign(process.env, { RESEND_API_KEY: 'k', FEEDBACK_TO: INBOX, FEEDBACK_FROM: 'Game <f@example.com>' });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
  console.warn = realWarn;
});

async function post(data, { origin = 'https://starfallrising.com', method = 'POST', ip = '1.2.3.4' } = {}) {
  const body = method === 'POST' ? (typeof data === 'string' ? data : JSON.stringify(data)) : undefined;
  const res = await handler(new Request('https://x.test/api/feedback', { method, headers: origin ? { origin } : {}, body }), { ip });
  const text = await res.text();
  assert.ok(!text.includes(INBOX), 'the answer never shows the inbox');
  return { status: res.status, ...(text && JSON.parse(text)) };
}

test('a message is emailed, with the tester as reply-to', async () => {
  assert.deepEqual(await post(good), { status: 200, ok: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.to, INBOX);
  assert.equal(sent[0].body.reply_to, 'tester@example.com');
  assert.equal(sent[0].body.subject, '[Starfall Rising] Fallo: It froze on stage 3');
  assert.match(sent[0].body.text, /It froze\non stage 3[\s\S]*Pixel 8/);
});

test('the email is optional', async () => {
  assert.equal((await post({ ...good, email: '' })).ok, true);
  assert.ok(!('reply_to' in sent[0].body));
});

test('bots get an ok and send nothing', async () => {
  assert.equal((await post({ ...good, website: 'x' })).ok, true);
  assert.equal((await post({ ...good, elapsed: 100 })).ok, true);
  assert.equal((await post({ ...good, elapsed: undefined })).ok, true);
  assert.equal(sent.length, 0);
});

test('bad requests are refused and send nothing', async () => {
  const errors = {
    invalid_category: { ...good, category: 'toString' },
    invalid_message: { ...good, message: '  ' },
    invalid_email: { ...good, email: 'a@b.c, d@e.f' },
    invalid_json: '{',
  };
  for (const [error, data] of Object.entries(errors)) assert.equal((await post(data)).error, error);
  assert.equal((await post({ ...good, message: 'x'.repeat(5001) })).error, 'invalid_message');
  assert.equal((await post('null')).error, 'invalid_json');
  assert.equal((await post(good, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await post(good, { origin: null })).status, 403);
  assert.equal((await post(null, { method: 'GET' })).status, 405);
  assert.equal((await post(null, { method: 'OPTIONS' })).status, 204);
  assert.equal(sent.length, 0);
});

test('a failure of Resend or missing settings is an error, without the inbox', async () => {
  resend = () => new Response(`only to ${INBOX}`, { status: 403 });
  assert.equal((await post(good)).error, 'send_failed');
  resend = () => { throw new Error('down'); };
  assert.equal((await post(good)).error, 'send_failed');
  delete process.env.FEEDBACK_TO;
  assert.equal((await post(good)).error, 'not_configured');
});

const labelled = () => sent.length === 1 && sent[0].body.subject.startsWith('[Posible spam] [Starfall Rising] ');
const normal = () => sent.length === 1 && sent[0].body.subject.startsWith('[Starfall Rising] ');

test('a phone next to a messaging app is delivered, labelled', async () => {
  for (const fields of [
    { message: "If you can't reach me by phone, message me on MAX or WhatsApp +79990000000" },
    { message: 'Напишите мне в Телеграм: +7 (999) 000-00-00' },
    { message: 'Write to me on Viber', device: '0079990000000' },
  ]) {
    sent = [];
    assert.equal((await post({ ...good, ...fields })).ok, true);
    assert.ok(labelled(), JSON.stringify(fields));
    assert.match(sent[0].body.text, /Posible spam: teléfono/);
  }
});

test('real messages are not labelled', async () => {
  for (const message of [
    'No suena cuando estoy en WhatsApp',
    'Please call me back at +34 600 000 000',
    'Con todo al max hice +12500000 puntos en la fase 30',
    'WhatsApp me tapa el juego. v0.16.1+29, 2026-12-29 07:30:00, Pixel 8',
    'Got a score of 488 000 000 with the laser at MAX',
  ]) {
    sent = [];
    await post({ ...good, message });
    assert.ok(normal(), message);
  }
});

test('ten messages an hour per IP, and the IP is not stored', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await post(good)).ok, true);
  assert.deepEqual(await post(good), { status: 429, ok: false, error: 'rate_limited' });
  assert.equal(sent.length, 10);
  assert.equal((await post(good, { ip: '5.6.7.8' })).ok, true);
  assert.ok(![...stored.keys()].some((k) => k.includes('1.2.3.4')));
});

test('an outage of the store blocks nobody', async () => {
  globalThis.fakeStore.get = async () => { throw new Error('down'); };
  assert.equal((await post(good)).ok, true);
});

test('captcha off: Cloudflare is not asked', async () => {
  await post({ ...good, turnstileToken: 't' });
  assert.ok(normal());
  assert.equal(verified.length, 0);
});

test('captcha on', async (t) => {
  const says = (...codes) => () => Response.json({ success: codes.length === 0, 'error-codes': codes });
  const run = async (answer, fields = { turnstileToken: 't' }) => {
    sent = [];
    verified = [];
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    cloudflare = answer;
    return post({ ...good, ...fields });
  };
  await t.test('a valid token goes through as normal', async () => {
    await run(says());
    assert.ok(normal());
    assert.deepEqual(verified, [{ secret: 'secret', response: 't', remoteip: '1.2.3.4' }]);
  });
  for (const code of ['invalid-input-response', 'timeout-or-duplicate']) {
    await t.test(`${code} is refused`, async () => {
      assert.deepEqual(await run(says(code)), { status: 403, ok: false, error: 'verification_failed' });
      assert.equal(sent.length, 0);
    });
  }
  const labels = {
    'no token': [says(), {}],
    'Cloudflare unreachable': [() => { throw new Error('down'); }],
    'Cloudflare answers no JSON': [() => new Response('<html>', { status: 503 })],
    'a wrong secret': [says('invalid-input-secret')],
  };
  for (const [name, args] of Object.entries(labels)) {
    await t.test(`${name}: delivered, labelled`, async () => {
      assert.equal((await run(...args)).ok, true);
      assert.ok(labelled());
    });
  }
});

test('the page and the function agree', () => {
  const select = page.match(/<select id="category">[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...select.matchAll(/value="(\w+)"/g)].map((m) => m[1]), Object.keys(CATEGORIES));
  const errors = new Function(`return ${page.match(/var ERRORS = (\{.*?\});/)[1]}`)();
  for (const code of ['invalid_message', 'invalid_email', 'rate_limited', 'verification_failed']) assert.ok(errors[code], code);
  assert.ok(page.match(/ENDPOINT = '([^']+)'/)[1].endsWith(config.path));
});

test('the page has every text in the nine languages', () => {
  const T = new Function(`${page.match(/var T = \{[\s\S]*?\n  \};/)[0]} return T;`)();
  const picker = [...page.match(/<select id="lang"[\s\S]*?<\/select>/)[0].matchAll(/value="(\w+)"/g)].map((m) => m[1]);
  assert.equal(picker.length, 9);
  assert.deepEqual(Object.keys(T).sort(), picker.sort());
  const used = [...page.matchAll(/data-t="(\w+)"/g)].map((m) => m[1]);
  for (const texts of Object.values(T)) {
    assert.deepEqual(Object.keys(texts).sort(), Object.keys(T.en).sort());
    for (const key of used) assert.ok(texts[key], key);
  }
});

test('no email address on the page', () => {
  assert.ok(!/mailto:|[\w.]+@[\w-]+\.\w/.test(page));
});
