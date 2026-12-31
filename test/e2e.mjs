// Runs the real SQL and function against a local Postgres + PostgREST, and the page in Chromium.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const [, , rest, managerKey, shots] = process.argv;
const b = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const h = b({ alg: 'HS256' }) + '.' + b({ role: 'service_role' });
process.env.SUPABASE_SERVICE_ROLE_KEY = h + '.' + crypto.createHmac('sha256', 'x'.repeat(40)).update(h).digest('base64url');
const proxy = http.createServer(async (q, s) => {
  const chunks = []; for await (const c of q) chunks.push(c);
  const r = await fetch(rest + q.url.replace('/rest/v1', ''), { method: q.method, headers: { authorization: q.headers.authorization, 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
  s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(await r.text());
}).listen(0);
process.env.SUPABASE_URL = 'http://127.0.0.1:' + proxy.address().port;
fs.copyFileSync(new URL('../setup/tasks.ts', import.meta.url), '/tmp/tasks-fn.mjs');
const { handler } = await import('/tmp/tasks-fn.mjs');
const post = async (path, body) => { const r = await handler(new Request('http://x/tasks' + path, { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, body: r.status === 202 ? null : await r.json() }; };
const api = async (op, args = {}, key = managerKey) => (await post('', { op, key, args })).body;

assert.equal((await api('state', {}, 'tm_wrong')).error, 'bad_key');
let s = await api('state');
assert.deepEqual([s.members, s.tasks], [[], []]);
for (const name of ['أحمد', 'سارة', 'محمد']) s = await api('member_add', { name });
assert.equal((await api('member_add', { name: ' أحمد ' })).error, 'name_taken');
const [ahmad, sara, moh] = s.members, ck = s.connector_key;

// every key opens only its own operations
assert.equal((await api('state', {}, ahmad.token)).error, 'bad_key');
assert.equal((await api('state', {}, ck)).error, 'bad_key');
assert.equal((await api('member.tasks', {}, managerKey)).error, 'bad_key');
assert.equal((await api('claude.note', { id: crypto.randomUUID() }, ck)).error, 'bad_input');

const id = crypto.randomUUID();
await api('note_save', { id, body: 'أحمد يجهز القائمة قبل الخميس. سارة تكلم المدربين اليوم ضروري. وحدا يحجز القاعة.' });
assert.equal((await api('note_draft', { id })).draft, null);
const rpc = async (method, params, key = ck) => post('/mcp?key=' + key, { jsonrpc: '2.0', id: 1, method, params });
assert.equal((await rpc('initialize', {}, 'bad')).status, 401);
assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).body.result.protocolVersion, '2025-06-18');
assert.equal((await post('/mcp?key=' + ck, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
assert.equal((await rpc('tools/list')).body.result.tools.length, 2);
const tool = async (name, args, key) => (await rpc('tools/call', { name, arguments: args }, key)).body.result;
assert.ok((await tool('get_note', { id }, 'tc_' + '0'.repeat(64))).isError);
const note = (await tool('get_note', { id })).content[0].text;
assert.match(note, /المدربين/); assert.match(note, /Team: \["أحمد","سارة","محمد"\]/); assert.match(note, /Today in Gaza: \d{4}-\d\d-\d\d \(\w+day\)/);
const T = (title, assignee, due, urgent = false, detail = '') => ({ title, detail, assignee, due, urgent });
assert.match((await tool('submit_tasks', { id, tasks: [T('س', null, '2027-02-30')] })).content[0].text, /real date/);
const iso = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
assert.ok(!(await tool('submit_tasks', { id, tasks: [T('التواصل مع المدربين', 'سارة', iso(0), true), T('تجهيز القائمة', 'أحمد', iso(3)), T('حجز القاعة', 'خالد', null)] })).isError);
const draft = (await api('note_draft', { id })).draft;
assert.deepEqual(draft.map((d) => d.member_id), [sara.id, ahmad.id, null]);

draft[2].member_id = ahmad.id; draft[2].due = iso(-1); draft[2].detail = 'القاعة الكبيرة <b>الطابق الثاني</b>';
s = await api('send', { id, tasks: draft });
assert.equal(s.tasks.length, 3);
s = await api('send', { id, tasks: draft });
assert.equal(s.tasks.length, 3, 'sending twice must not duplicate');
assert.ok((await tool('get_note', { id })).isError, 'the transcript is gone after sending');

// a member sees and changes only their own tasks
const mine = await api('member.tasks', {}, ahmad.token);
assert.equal(mine.tasks.length, 2); assert.ok(!JSON.stringify(mine).includes('المدربين'));
assert.equal((await api('member.done', { id: s.tasks.find((t) => t.member_id === sara.id).id, done: true }, ahmad.token)).error, 'not_found');

const { chromium } = createRequire('/')('playwright');
const br = await chromium.launch(), p = await br.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 });
const errors = []; p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let offline = false;
await p.route('https://abcdefghijklmnopqrst.supabase.co/**', async (r) => {
  if (offline) return r.abort();
  const q = r.request(), x = await handler(new Request('http://x/tasks', { method: q.method(), body: q.postData() || undefined }));
  await r.fulfill({ status: x.status, headers: Object.fromEntries(x.headers), body: await x.text() });
});
const root = new URL('..', import.meta.url).pathname;
await p.route('https://page.test/**', (r) => { const f = new URL(r.request().url()).pathname; r.fulfill({ path: root + (f === '/' ? 'index.html' : f) }); });
await p.goto('https://page.test/#abcdefghijklmnopqrst.' + ahmad.token);
await p.waitForSelector('#open li');
assert.equal(await p.locator('#open li').count(), 2);
assert.equal(await p.locator('#open b').count(), 0, 'task text is never HTML');
await p.screenshot({ path: shots + '/member1.png' });
await p.locator('#open input').first().click();
await p.waitForSelector('#done li');
assert.equal(await p.locator('#open li').count(), 1);
await p.screenshot({ path: shots + '/member2.png' });
assert.deepEqual(errors, []);
offline = true;
await p.locator('#open input').first().click();
await p.waitForFunction(() => document.querySelector('#msg').textContent.includes('لم يُحفظ'));
assert.equal(await p.locator('#open input').first().isChecked(), false);
offline = false;
s = await api('state');
assert.equal(s.tasks.filter((t) => t.done_at).length, 1); assert.ok(s.members[0].seen_at); assert.equal(s.members[1].seen_at, null);
s = await api('member_new_link', { id: ahmad.id });
await p.reload(); await p.waitForFunction(() => document.querySelector('#msg').textContent.includes('لم يعد صالحاً'));

const tk = s.tasks.find((t) => t.member_id === sara.id);
s = await api('task_save', { ...tk, title: 'معدلة', member_id: moh.id, due: null });
assert.deepEqual([s.tasks.find((t) => t.id === tk.id).title, s.tasks.find((t) => t.id === tk.id).due], ['معدلة', null]);
s = await api('task_delete', { id: tk.id }); assert.equal(s.tasks.length, 2);
s = await api('member_remove', { id: ahmad.id }); assert.deepEqual([s.members.length, s.tasks.length], [2, 0]);
await br.close(); proxy.close(); console.log('E2E OK');
