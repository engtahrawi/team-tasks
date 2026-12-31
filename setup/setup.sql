-- مهام الفريق: يُشغّل مرة واحدة في Supabase (SQL Editor ثم Run). تشغيله مرة ثانية آمن ويعرض نفس المفتاح.
-- لا يصل أحد إلى هذه الجداول من الخارج: كل شيء يمر عبر الدالة team_api، ولا يستدعيها إلا Edge Function.

create table if not exists public.team_config (
  one           boolean primary key default true check (one),
  manager_key   text not null,
  connector_key text not null
);
create table if not exists public.team_members (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  token      text not null unique,
  created_at timestamptz not null default now(),
  seen_at    timestamptz
);
create table if not exists public.team_notes (
  id         uuid primary key,
  body       text,
  draft      jsonb,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
create table if not exists public.team_tasks (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid not null references public.team_members (id) on delete cascade,
  title      text not null,
  detail     text not null default '',
  due        date,
  urgent     boolean not null default false,
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists team_tasks_member on public.team_tasks (member_id);

alter table public.team_config  enable row level security;
alter table public.team_members enable row level security;
alter table public.team_notes   enable row level security;
alter table public.team_tasks   enable row level security;
revoke all on public.team_config, public.team_members, public.team_notes, public.team_tasks from anon, authenticated, public;

create or replace function public.team_secret() returns text language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
$$;

insert into public.team_config (manager_key, connector_key)
values ('tm_' || public.team_secret(), 'tc_' || public.team_secret())
on conflict (one) do nothing;

create or replace function public.team_task_json(t public.team_tasks) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'member_id', t.member_id, 'title', t.title, 'detail', t.detail,
    'due', t.due, 'urgent', t.urgent, 'done_at', t.done_at)
$$;

-- k: مفتاح المدير أو الموصل أو رابط الشاب، وكل مفتاح لا يفتح إلا عملياته.
create or replace function public.team_api(op text, k text, a jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  cfg public.team_config;
  me  public.team_members;
  n   public.team_notes;
  t   jsonb;
  cnt int;
begin
  select * into cfg from public.team_config;

  if op like 'member.%' then
    select * into me from public.team_members where token = k;
    if me.id is null then return jsonb_build_object('error', 'bad_key'); end if;

    if op = 'member.done' then
      update public.team_tasks
         set done_at = case when (a->>'done')::boolean then coalesce(done_at, now()) end
       where id = (a->>'id')::uuid and member_id = me.id;
      if not found then return jsonb_build_object('error', 'not_found'); end if;
    elsif op <> 'member.tasks' then
      return jsonb_build_object('error', 'bad_op');
    end if;
    update public.team_members set seen_at = now() where id = me.id;
    return jsonb_build_object('name', me.name, 'tasks', coalesce((
      select jsonb_agg(public.team_task_json(x) order by x.done_at desc nulls first, x.due nulls last, x.urgent desc, x.created_at)
      from public.team_tasks x
      where x.member_id = me.id and (x.done_at is null or x.done_at > now() - interval '14 days')), '[]'::jsonb));
  end if;

  if op like 'claude.%' then
    if k is distinct from cfg.connector_key then return jsonb_build_object('error', 'bad_key'); end if;
    select * into n from public.team_notes where id = (a->>'id')::uuid;
    if n.id is null then return jsonb_build_object('error', 'not_found'); end if;
    if n.sent_at is not null then return jsonb_build_object('error', 'already_sent'); end if;
    if op = 'claude.note' then
      return jsonb_build_object('body', n.body, 'members',
        coalesce((select jsonb_agg(m.name order by m.created_at) from public.team_members m), '[]'::jsonb));
    elsif op = 'claude.draft' then
      update public.team_notes set draft = (
        select coalesce(jsonb_agg((d.v - 'assignee') || jsonb_build_object('member_id',
          -- اسم مكرر عند شخصين يُترك للمدير بدل التخمين
          (select case when count(*) = 1 then min(m.id::text) end from public.team_members m where m.name = d.v->>'assignee')) order by d.i), '[]'::jsonb)
        from jsonb_array_elements(a->'tasks') with ordinality d(v, i))
      where id = n.id;
      return '{"ok":true}'::jsonb;
    end if;
    return jsonb_build_object('error', 'bad_op');
  end if;

  if k is distinct from cfg.manager_key then return jsonb_build_object('error', 'bad_key'); end if;

  if op = 'state' then
    null;
  elsif op = 'member_add' then
    if btrim(coalesce(a->>'name', '')) = '' then return jsonb_build_object('error', 'bad_input'); end if;
    if exists (select 1 from public.team_members where name = btrim(a->>'name')) then return jsonb_build_object('error', 'name_taken'); end if;
    insert into public.team_members (name, token) values (left(btrim(a->>'name'), 60), public.team_secret());
  elsif op = 'member_new_link' then
    update public.team_members set token = public.team_secret(), seen_at = null where id = (a->>'id')::uuid;
  elsif op = 'member_remove' then
    delete from public.team_members where id = (a->>'id')::uuid;
  elsif op = 'note_save' then
    -- طلب جديد لنفس التسجيل يمسح الفرز السابق
    insert into public.team_notes (id, body) values ((a->>'id')::uuid, left(a->>'body', 60000))
    on conflict (id) do update set body = excluded.body, draft = null where public.team_notes.sent_at is null;
    delete from public.team_notes where created_at < now() - interval '30 days';
    return '{"ok":true}'::jsonb;
  elsif op = 'note_draft' then
    select * into n from public.team_notes where id = (a->>'id')::uuid;
    return jsonb_build_object('draft', n.draft);
  elsif op = 'send' then
    select * into n from public.team_notes where id = (a->>'id')::uuid for update;
    -- إعادة الإرسال بعد انقطاع الإنترنت لا تكرر المهام
    if n.sent_at is null then
      insert into public.team_notes (id, sent_at) values ((a->>'id')::uuid, now())
      on conflict (id) do update set body = null, draft = null, sent_at = now() where public.team_notes.sent_at is null;
      get diagnostics cnt = row_count;
      if cnt = 1 then
        for t in select * from jsonb_array_elements(a->'tasks') loop
          insert into public.team_tasks (member_id, title, detail, due, urgent) values ((t->>'member_id')::uuid,
            left(btrim(t->>'title'), 300), left(coalesce(t->>'detail', ''), 1000), nullif(t->>'due', '')::date, coalesce((t->>'urgent')::boolean, false));
        end loop;
      end if;
    end if;
  elsif op = 'task_save' then
    update public.team_tasks set member_id = (a->>'member_id')::uuid, title = left(btrim(a->>'title'), 300),
      detail = left(coalesce(a->>'detail', ''), 1000), due = nullif(a->>'due', '')::date, urgent = coalesce((a->>'urgent')::boolean, false)
    where id = (a->>'id')::uuid;
  elsif op = 'task_delete' then
    delete from public.team_tasks where id = (a->>'id')::uuid;
  else
    return jsonb_build_object('error', 'bad_op');
  end if;

  return jsonb_build_object('connector_key', cfg.connector_key,
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'token', m.token, 'seen_at', m.seen_at) order by m.created_at)
      from public.team_members m), '[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(public.team_task_json(x) order by x.done_at desc nulls first, x.due nulls last, x.urgent desc, x.created_at)
      from public.team_tasks x where x.done_at is null or x.done_at > now() - interval '30 days'), '[]'::jsonb));
end;
$$;

revoke execute on function public.team_api(text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.team_secret() from public, anon, authenticated;
revoke execute on function public.team_task_json(public.team_tasks) from public, anon, authenticated;
grant execute on function public.team_api(text, text, jsonb) to service_role;

-- انسخ هذا المفتاح إلى إعدادات التطبيق. لا ترسله لأحد.
select manager_key as "مفتاح المدير" from public.team_config;
