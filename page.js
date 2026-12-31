'use strict';
// The link is  .../#<supabase project>.<personal key>  so the key never reaches the page's host.
const $ = (id) => document.getElementById(id);
let api, key, busy = 0, version = 0;

function day(due) {
  const [y, m, d] = due.split('-').map(Number), date = new Date(y, m - 1, d), now = new Date();
  const diff = Math.round((date - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  if (diff === -1) return ['متأخرة منذ أمس', true];
  if (diff < 0) return ['متأخرة، كان موعدها ' + d + '/' + m, true];
  if (diff === 0) return ['اليوم', false];
  if (diff === 1) return ['غداً', false];
  return [(diff < 7 ? date.toLocaleDateString('ar', { weekday: 'long' }) + ' ' : '') + d + '/' + m, false];
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function say(text, bad) {
  $('msg').textContent = text || '';
  $('msg').hidden = !text;
  $('msg').className = bad ? 'r' : '';
}

function item(t) {
  const li = el('li', t.done_at ? 'done' : ''), label = el('label'), box = el('input'), body = el('div', 'b'), chips = el('div', 'k');
  box.type = 'checkbox';
  box.checked = !!t.done_at;
  box.onchange = () => toggle(t, box);
  body.append(el('div', 't', t.title));
  if (t.detail && !t.done_at) body.append(el('div', 'd', t.detail));
  if (!t.done_at) {
    if (t.due) { const [s, late] = day(t.due); chips.append(el('span', late ? 'r' : '', s)); }
    if (t.urgent) chips.append(el('span', 'r', 'عاجل'));
    if (chips.children.length) body.append(chips);
  }
  label.append(box, body);
  li.append(label);
  return li;
}

function show(r) {
  $('who').textContent = r.name;
  const open = r.tasks.filter((t) => !t.done_at), done = r.tasks.filter((t) => t.done_at);
  $('open').replaceChildren(...open.map(item));
  $('done').replaceChildren(...done.map(item));
  $('doneBox').hidden = !done.length;
  say(open.length ? 'اضغط الدائرة عندما تنهي المهمة.' : 'لا توجد مهام عليك الآن.');
}

async function call(op, args) {
  const res = await fetch(api, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, key, args }) });
  const r = await res.json();
  if (r.error) throw Object.assign(new Error(r.error), { code: r.error });
  return r;
}

const reason = (e) => e.code === 'bad_key' ? 'هذا الرابط لم يعد صالحاً. اطلب رابطاً جديداً من المدير.'
  : e.code === 'not_found' ? 'هذه المهمة حُذفت.' : 'تعذر الاتصال. تأكد من الإنترنت.';

async function load() {
  if (busy) return;
  const v = ++version;
  try {
    const r = await call('member.tasks', {});
    if (v === version && !busy) show(r);
  } catch (e) {
    if (e.code === 'bad_key') { $('open').replaceChildren(); $('doneBox').hidden = true; }
    say(reason(e), true);
  }
}

async function toggle(t, box) {
  busy++;
  version++;
  box.disabled = true;
  let r, error;
  try { r = await call('member.done', { id: t.id, done: box.checked }); } catch (e) { error = e; }
  busy--;
  box.disabled = false;
  if (r && !busy) show(r);
  if (error) { box.checked = !box.checked; say(reason(error) + ' لم يُحفظ التغيير.', true); }
}

function start() {
  const m = /^#([a-z0-9]{10,40})\.([0-9a-f]{64})$/.exec(location.hash);
  if (!m) { say('افتح الرابط الكامل الذي أرسله لك المدير.', true); return; }
  api = 'https://' + m[1] + '.supabase.co/functions/v1/tasks';
  key = m[2];
  load();
}

addEventListener('hashchange', start);
document.addEventListener('visibilitychange', () => { if (!document.hidden && key) load(); });
setInterval(() => { if (!document.hidden && key) load(); }, 60000);
start();
