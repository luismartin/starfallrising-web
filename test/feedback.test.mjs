// The form (GitHub Pages) and its function (Netlify) deploy separately:
// these keep the two in step. `npm test`, no install needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import handler, { CATEGORIES, config } from '../netlify/functions/feedback.mjs';

const page = readFileSync(new URL('../feedback/index.html', import.meta.url), 'utf8');
const INBOX = 'inbox@example.com';
const good = { category: 'bug', message: 'It froze\non stage 3', email: 'tester@example.com', device: 'Pixel 8', lang: 'en', website: '', elapsed: 9000 };

const realFetch = globalThis.fetch;
const realError = console.error;
let sent;
let resend;
beforeEach(() => {
  sent = [];
  resend = () => Response.json({ id: '1' });
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return resend();
  };
  console.error = () => {};
  Object.assign(process.env, { RESEND_API_KEY: 'k', FEEDBACK_TO: INBOX, FEEDBACK_FROM: 'Game <f@example.com>' });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

async function post(data, { origin = 'https://starfallrising.com', method = 'POST' } = {}) {
  const body = method === 'POST' ? (typeof data === 'string' ? data : JSON.stringify(data)) : undefined;
  const res = await handler(new Request('https://x.test/api/feedback', { method, headers: { origin }, body }));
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

test('the page and the function agree', () => {
  const select = page.match(/<select id="category">[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...select.matchAll(/value="(\w+)"/g)].map((m) => m[1]), Object.keys(CATEGORIES));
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
