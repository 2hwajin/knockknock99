-- 낙낙 전체 스키마 (여러 번 실행해도 안전). Supabase SQL Editor에서 실행하세요.

-- ───────── 1) 기록 ─────────
create table if not exists public.records (
  client_record_id text primary key,            -- 멱등 UPSERT 키
  user_id uuid default auth.uid(),
  activity_date date not null,
  keywords text not null,
  memo text,
  category text,
  tags text[] default '{}',
  journal text,
  photo_url text,                               -- (구버전) data URL. 앱이 자동으로 Storage로 옮기고 비웁니다
  photo_path text,                              -- Storage 경로: <user_id>/<client_record_id>.jpg
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table public.records add column if not exists photo_path text;
-- 기록 확장: 소분류, 시간(분), 금액(원), 함께한 사람 (모두 선택 입력)
alter table public.records add column if not exists subcategory text;
alter table public.records add column if not exists minutes integer;
alter table public.records add column if not exists cost integer;
alter table public.records add column if not exists companions text[] default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'records_extra_chk') then
    alter table public.records add constraint records_extra_chk check (
      (minutes is null or minutes between 0 and 1440) and (cost is null or cost between 0 and 100000000)
      and (subcategory is null or char_length(subcategory) <= 30) and (companions is null or cardinality(companions) <= 5));
  end if;
end $$;
alter table public.records enable row level security;
drop policy if exists "own records" on public.records;
create policy "own records" on public.records
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ───────── 2) AI 사용량 제한 ─────────
-- 한도는 함수 안에 고정되어 있어 클라이언트가 조작할 수 없습니다. 숫자를 바꾸려면 아래 case 문을 수정하세요.
create table if not exists public.ai_usage (
  user_id uuid not null,
  fn text not null,
  day date not null,
  count int not null default 0,
  primary key (user_id, fn, day)
);
alter table public.ai_usage enable row level security;      -- 정책 없음 = 직접 접근 불가 (아래 RPC로만 증가)

-- 서비스 전체 일일 상한(비용 보호). 행을 바꿔 조절하세요: update public.ai_limits set daily_cap = 5000 where fn = 'analyze';
-- 행이 없으면 상한 없음. 아래 숫자는 기본값이며 이미 행이 있으면 덮어쓰지 않습니다.
create table if not exists public.ai_limits (fn text primary key, daily_cap int not null check (daily_cap >= 0));
alter table public.ai_limits enable row level security;                 -- 정책 없음 = 클라이언트 접근 불가
insert into public.ai_limits (fn, daily_cap) values ('analyze', 3000), ('recommend', 1000) on conflict do nothing;
create table if not exists public.ai_usage_total (fn text not null, day date not null, count int not null default 0, primary key (fn, day));
alter table public.ai_usage_total enable row level security;

-- 반환 컬럼이 바뀌었으므로 이전 함수를 지우고 다시 만듭니다. reason: 'user_limit'(내 한도) | 'service_limit'(서비스 전체 상한)
drop function if exists public.consume_ai_quota(text);
create function public.consume_ai_quota(p_fn text)
returns table (allowed boolean, remaining int, reason text)
language plpgsql security definer set search_path = public as $$
declare v_limit int; v_count int; v_cap int; v_total int; v_day date := (now() at time zone 'Asia/Seoul')::date;
begin
  if auth.uid() is null then return query select false, 0, 'user_limit'::text; return; end if;
  v_limit := case p_fn when 'analyze' then 30 when 'recommend' then 10 else 0 end;   -- 사용자당 하루 한도 (한국 시간 기준)
  if v_limit = 0 then return query select false, 0, 'user_limit'::text; return; end if;
  insert into public.ai_usage as u (user_id, fn, day, count)
  values (auth.uid(), p_fn, v_day, 1)
  on conflict (user_id, fn, day) do update set count = u.count + 1 where u.count < v_limit
  returning u.count into v_count;
  if v_count is null then return query select false, 0, 'user_limit'::text; return; end if;
  select daily_cap into v_cap from public.ai_limits where fn = p_fn;
  if v_cap is not null then
    insert into public.ai_usage_total as t (fn, day, count) values (p_fn, v_day, 1)
    on conflict (fn, day) do update set count = t.count + 1 where t.count < v_cap
    returning t.count into v_total;
    if v_total is null then                                                -- 서비스 상한 도달: 방금 차감한 내 1회를 되돌린다
      update public.ai_usage set count = count - 1 where user_id = auth.uid() and fn = p_fn and day = v_day;
      return query select false, 0, 'service_limit'::text; return;
    end if;
  end if;
  return query select true, v_limit - v_count, ''::text;
end $$;
revoke all on function public.consume_ai_quota(text) from public, anon;
grant execute on function public.consume_ai_quota(text) to authenticated;

-- ───────── 3) 사진 Storage (비공개 버킷, 본인 폴더만 접근) ─────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = 2097152;

drop policy if exists "photos read own" on storage.objects;
create policy "photos read own" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "photos insert own" on storage.objects;
create policy "photos insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "photos update own" on storage.objects;
create policy "photos update own" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "photos delete own" on storage.objects;
create policy "photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ───────── 4) 취향 메이트 ─────────
create table if not exists public.profiles (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 1 and 20),
  bio text not null default '' check (char_length(bio) <= 80),
  is_public boolean not null default false,
  cats jsonb not null default '{}'::jsonb check (pg_column_size(cats) < 2000),   -- {카테고리: 기록수}
  tags text[] not null default '{}' check (cardinality(tags) <= 20),               -- 자주 쓰는 태그 상위 N개
  record_count int not null default 0,
  updated_at timestamptz default now()
);
create table if not exists public.mate_links (
  from_user uuid not null default auth.uid() references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('interest', 'request')),     -- 관심 등록 / 매칭 신청
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz default now(),
  primary key (from_user, to_user, kind),
  check (from_user <> to_user)
);
alter table public.profiles enable row level security;
alter table public.mate_links enable row level security;

drop policy if exists "profiles select" on public.profiles;
create policy "profiles select" on public.profiles for select to authenticated using (
  user_id = auth.uid() or is_public
  or exists (select 1 from public.mate_links l where l.kind = 'request' and l.from_user = profiles.user_id and l.to_user = auth.uid())
  or exists (select 1 from public.mate_links l where l.kind = 'request' and l.status = 'accepted' and l.to_user = profiles.user_id and l.from_user = auth.uid())
);
drop policy if exists "profiles insert" on public.profiles;
create policy "profiles insert" on public.profiles for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "profiles update" on public.profiles;
create policy "profiles update" on public.profiles for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "profiles delete" on public.profiles;
create policy "profiles delete" on public.profiles for delete to authenticated using (user_id = auth.uid());

drop policy if exists "links select" on public.mate_links;
create policy "links select" on public.mate_links for select to authenticated
  using (from_user = auth.uid() or (to_user = auth.uid() and kind = 'request'));
drop policy if exists "links insert" on public.mate_links;
create policy "links insert" on public.mate_links for insert to authenticated with check (
  from_user = auth.uid() and status = 'pending'
  and exists (select 1 from public.profiles me where me.user_id = auth.uid() and me.is_public)       -- 나도 공개 프로필이어야 함
  and exists (select 1 from public.profiles p where p.user_id = to_user and p.is_public)             -- 상대도 공개 프로필이어야 함
  and (kind = 'interest' or (select count(*) from public.mate_links m
        where m.from_user = auth.uid() and m.kind = 'request' and m.status = 'pending') < 10)         -- 대기 중 신청 최대 10개
);
drop policy if exists "links delete" on public.mate_links;
create policy "links delete" on public.mate_links for delete to authenticated using (from_user = auth.uid());
drop policy if exists "links respond" on public.mate_links;
create policy "links respond" on public.mate_links for update to authenticated
  using (to_user = auth.uid() and kind = 'request')
  with check (to_user = auth.uid() and kind = 'request' and status in ('accepted', 'declined'));
revoke update on public.mate_links from authenticated;
grant update (status) on public.mate_links to authenticated;                                           -- 받은 사람은 status만 변경 가능

-- ───────── 5) 모임 (수요 기반: 0/0으로 열고, 신청한 사람들이 안에서 만들어간다) ─────────
-- 카드의 n/m = 참여자 수(개설자 제외) / 최소 성사 인원(0 = 미정)
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  owner_nickname text not null check (char_length(owner_nickname) between 1 and 20),
  title text not null check (char_length(title) between 1 and 40),
  description text not null default '' check (char_length(description) <= 300),
  category text not null default '기타',
  tags text[] not null default '{}' check (cardinality(tags) <= 5),
  min_members int not null default 0 check (min_members between 0 and 50),
  member_count int not null default 0,                          -- 트리거가 관리 (클라이언트 수정 불가)
  status text not null default 'open' check (status in ('open', 'closed')),
  notice text not null default '' check (char_length(notice) <= 300),
  notice_at timestamptz,
  confirmed_proposal_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 1 and 20),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create table if not exists public.group_proposals (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 1 and 20),
  starts_at timestamptz not null,
  place text not null check (char_length(place) between 1 and 40),
  note text not null default '' check (char_length(note) <= 100),
  created_at timestamptz not null default now()
);
create table if not exists public.group_votes (
  proposal_id uuid not null references public.group_proposals(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (proposal_id, user_id)
);
create table if not exists public.group_comments (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 1 and 20),
  body text not null check (char_length(body) between 1 and 300),
  created_at timestamptz not null default now()
);
create table if not exists public.group_messages (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.groups(id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nickname text not null check (char_length(nickname) between 1 and 20),
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists group_members_user_idx on public.group_members (user_id);
create index if not exists group_messages_group_idx on public.group_messages (group_id, id);

-- 멤버 판별 / 모집 중 판별 (RLS 재귀를 피하려고 security definer)
create or replace function public.is_group_member(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.groups g where g.id = gid and g.owner_id = auth.uid())
      or exists (select 1 from public.group_members m where m.group_id = gid and m.user_id = auth.uid());
$$;
create or replace function public.group_is_open(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.groups g where g.id = gid and g.status = 'open');
$$;
revoke all on function public.is_group_member(uuid), public.group_is_open(uuid) from public, anon;
grant execute on function public.is_group_member(uuid), public.group_is_open(uuid) to authenticated;

-- 참여자 수 자동 집계
create or replace function public.sync_group_member_count() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then update public.groups set member_count = member_count + 1 where id = new.group_id;
  elsif tg_op = 'DELETE' then update public.groups set member_count = greatest(member_count - 1, 0) where id = old.group_id; end if;
  return null;
end $$;
drop trigger if exists trg_group_member_count on public.group_members;
create trigger trg_group_member_count after insert or delete on public.group_members
  for each row execute function public.sync_group_member_count();

-- 도배 방지: 같은 모임에서 1초 안에 연속 글/메시지 불가
create or replace function public.throttle_group_posts() returns trigger
language plpgsql security definer set search_path = public as $$
declare v boolean;
begin
  execute format('select exists (select 1 from public.%I where group_id = $1 and author_id = $2 and created_at > now() - interval ''1 second'')', tg_table_name)
    into v using new.group_id, new.author_id;
  if v then raise exception 'too_fast' using errcode = 'P0429'; end if;
  return new;
end $$;
drop trigger if exists trg_throttle_comments on public.group_comments;
create trigger trg_throttle_comments before insert on public.group_comments for each row execute function public.throttle_group_posts();
drop trigger if exists trg_throttle_messages on public.group_messages;
create trigger trg_throttle_messages before insert on public.group_messages for each row execute function public.throttle_group_posts();

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_proposals enable row level security;
alter table public.group_votes enable row level security;
alter table public.group_comments enable row level security;
alter table public.group_messages enable row level security;

-- groups: 목록은 로그인한 누구나 볼 수 있음(발견용). 만들기는 열려 있는 모임 5개까지, 수정/삭제는 개설자만.
drop policy if exists "groups select" on public.groups;
create policy "groups select" on public.groups for select to authenticated using (true);
drop policy if exists "groups insert" on public.groups;
create policy "groups insert" on public.groups for insert to authenticated with check (
  owner_id = auth.uid()
  and (select count(*) from public.groups x where x.owner_id = auth.uid() and x.status = 'open') < 5
);
drop policy if exists "groups update" on public.groups;
create policy "groups update" on public.groups for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "groups delete" on public.groups;
create policy "groups delete" on public.groups for delete to authenticated using (owner_id = auth.uid());
revoke all on public.groups from anon, authenticated;
grant select, delete on public.groups to authenticated;
grant insert (owner_nickname, title, description, category, tags, min_members) on public.groups to authenticated;       -- member_count 등은 조작 불가
grant update (title, description, category, tags, min_members, status, notice, notice_at, confirmed_proposal_id, updated_at) on public.groups to authenticated;

-- group_members: 신청 즉시 참여(모집 중인 모임, 최대 20개 모임). 멤버 목록은 멤버/개설자만 열람. 탈퇴는 본인, 내보내기는 개설자.
drop policy if exists "gm select" on public.group_members;
create policy "gm select" on public.group_members for select to authenticated
  using (user_id = auth.uid() or public.is_group_member(group_id));
drop policy if exists "gm insert" on public.group_members;
create policy "gm insert" on public.group_members for insert to authenticated with check (
  user_id = auth.uid()
  and exists (select 1 from public.groups g where g.id = group_id and g.status = 'open' and g.owner_id <> auth.uid())
  and (select count(*) from public.group_members m where m.user_id = auth.uid()) < 20
);
drop policy if exists "gm delete" on public.group_members;
create policy "gm delete" on public.group_members for delete to authenticated using (
  user_id = auth.uid()
  or exists (select 1 from public.groups g where g.id = group_members.group_id and g.owner_id = auth.uid())
);

-- 일정·장소 제안 (멤버·개설자만, 1인당 모임당 5개)
drop policy if exists "gp select" on public.group_proposals;
create policy "gp select" on public.group_proposals for select to authenticated using (public.is_group_member(group_id));
drop policy if exists "gp insert" on public.group_proposals;
create policy "gp insert" on public.group_proposals for insert to authenticated with check (
  author_id = auth.uid() and public.is_group_member(group_id) and public.group_is_open(group_id)
  and (select count(*) from public.group_proposals p where p.group_id = group_proposals.group_id and p.author_id = auth.uid()) < 5
);
drop policy if exists "gp delete" on public.group_proposals;
create policy "gp delete" on public.group_proposals for delete to authenticated using (
  author_id = auth.uid()
  or exists (select 1 from public.groups g where g.id = group_proposals.group_id and g.owner_id = auth.uid())
);

-- 투표
drop policy if exists "gv select" on public.group_votes;
create policy "gv select" on public.group_votes for select to authenticated using (
  exists (select 1 from public.group_proposals p where p.id = group_votes.proposal_id and public.is_group_member(p.group_id))
);
drop policy if exists "gv insert" on public.group_votes;
create policy "gv insert" on public.group_votes for insert to authenticated with check (
  user_id = auth.uid()
  and exists (select 1 from public.group_proposals p where p.id = proposal_id and public.is_group_member(p.group_id) and public.group_is_open(p.group_id))
);
drop policy if exists "gv delete" on public.group_votes;
create policy "gv delete" on public.group_votes for delete to authenticated using (user_id = auth.uid());

-- 의견 보드
drop policy if exists "gc select" on public.group_comments;
create policy "gc select" on public.group_comments for select to authenticated using (public.is_group_member(group_id));
drop policy if exists "gc insert" on public.group_comments;
create policy "gc insert" on public.group_comments for insert to authenticated
  with check (author_id = auth.uid() and public.is_group_member(group_id) and public.group_is_open(group_id));
drop policy if exists "gc delete" on public.group_comments;
create policy "gc delete" on public.group_comments for delete to authenticated using (
  author_id = auth.uid()
  or exists (select 1 from public.groups g where g.id = group_comments.group_id and g.owner_id = auth.uid())
);

-- 채팅
drop policy if exists "gmsg select" on public.group_messages;
create policy "gmsg select" on public.group_messages for select to authenticated using (public.is_group_member(group_id));
drop policy if exists "gmsg insert" on public.group_messages;
create policy "gmsg insert" on public.group_messages for insert to authenticated
  with check (author_id = auth.uid() and public.is_group_member(group_id) and public.group_is_open(group_id));
drop policy if exists "gmsg delete" on public.group_messages;
create policy "gmsg delete" on public.group_messages for delete to authenticated using (
  author_id = auth.uid()
  or exists (select 1 from public.groups g where g.id = group_messages.group_id and g.owner_id = auth.uid())
);

-- ───────── 6) 신고 · 차단 · 금칙어 ─────────
-- hidden: 서로 다른 3명 이상이 신고하면 자동으로 가려집니다(작성자 본인에게만 보임). 검토 후 직접 되돌리거나 삭제하세요(README 참고).
alter table public.groups         add column if not exists hidden boolean not null default false;
alter table public.group_messages add column if not exists hidden boolean not null default false;
alter table public.group_comments add column if not exists hidden boolean not null default false;
alter table public.profiles       add column if not exists hidden boolean not null default false;

create table if not exists public.user_blocks (
  blocker uuid not null default auth.uid() references auth.users(id) on delete cascade,
  blocked uuid not null references auth.users(id) on delete cascade,
  nickname text not null default '' check (char_length(nickname) <= 20),      -- 차단 목록에 보여줄 이름(스냅샷)
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
alter table public.user_blocks enable row level security;
drop policy if exists "blocks select" on public.user_blocks;
create policy "blocks select" on public.user_blocks for select to authenticated using (blocker = auth.uid());
drop policy if exists "blocks insert" on public.user_blocks;
create policy "blocks insert" on public.user_blocks for insert to authenticated with check (
  blocker = auth.uid() and (select count(*) from public.user_blocks b where b.blocker = auth.uid()) < 200
);
drop policy if exists "blocks delete" on public.user_blocks;
create policy "blocks delete" on public.user_blocks for delete to authenticated using (blocker = auth.uid());
revoke update on public.user_blocks from authenticated, anon;

-- 상대가 나를 차단했는지(RLS 안에서 쓰는 보조 함수. 결과는 거절/허용으로만 드러남)
create or replace function public.blocked_by(target uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_blocks b where b.blocker = target and b.blocked = auth.uid());
$$;
create or replace function public.i_blocked(target uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_blocks b where b.blocker = auth.uid() and b.blocked = target);
$$;
revoke all on function public.blocked_by(uuid), public.i_blocked(uuid) from public, anon;
grant execute on function public.blocked_by(uuid), public.i_blocked(uuid) to authenticated;

-- 차단하면 둘 사이의 메이트 신청/관심 기록을 지운다
create or replace function public.on_block() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.mate_links
   where (from_user = new.blocker and to_user = new.blocked) or (from_user = new.blocked and to_user = new.blocker);
  return null;
end $$;
drop trigger if exists trg_on_block on public.user_blocks;
create trigger trg_on_block after insert on public.user_blocks for each row execute function public.on_block();

-- 신고
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter uuid not null default auth.uid() references auth.users(id) on delete cascade,
  target_type text not null check (target_type in ('group', 'message', 'comment', 'profile')),
  target_id text not null check (char_length(target_id) <= 64),
  target_user uuid,                                                     -- 트리거가 채움(클라이언트 값 무시)
  reason text not null check (reason in ('spam', 'abuse', 'sexual', 'privacy', 'other')),
  detail text not null default '' check (char_length(detail) <= 200),
  created_at timestamptz not null default now(),
  unique (reporter, target_type, target_id)
);
alter table public.reports enable row level security;
drop policy if exists "reports select own" on public.reports;
create policy "reports select own" on public.reports for select to authenticated using (reporter = auth.uid());
drop policy if exists "reports insert" on public.reports;
create policy "reports insert" on public.reports for insert to authenticated with check (
  reporter = auth.uid()
  and (select count(*) from public.reports r where r.reporter = auth.uid() and r.created_at > now() - interval '1 day') < 20   -- 하루 20건
);
revoke all on public.reports from anon, authenticated;
grant select on public.reports to authenticated;
grant insert (target_type, target_id, reason, detail) on public.reports to authenticated;

create or replace function public.before_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_group uuid;
begin
  new.reporter := auth.uid();
  if new.target_type = 'group' then
    select owner_id into v_user from public.groups where id = new.target_id::uuid;
  elsif new.target_type = 'message' then
    select author_id, group_id into v_user, v_group from public.group_messages where id = new.target_id::bigint;
  elsif new.target_type = 'comment' then
    select author_id, group_id into v_user, v_group from public.group_comments where id = new.target_id::uuid;
  else
    select user_id into v_user from public.profiles where user_id = new.target_id::uuid and is_public;
  end if;
  if v_user is null then raise exception 'no_target' using errcode = 'P0404'; end if;
  if v_user = auth.uid() then raise exception 'self_report' using errcode = 'P0403'; end if;
  -- 메시지/댓글은 그 모임 멤버만 신고 가능(남의 ID를 찍어 가리는 어뷰징 방지)
  if v_group is not null and not public.is_group_member(v_group) then raise exception 'not_member' using errcode = '42501'; end if;
  new.target_user := v_user;
  return new;
end $$;
drop trigger if exists trg_before_report on public.reports;
create trigger trg_before_report before insert on public.reports for each row execute function public.before_report();

create or replace function public.after_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  select count(distinct reporter) into n from public.reports where target_type = new.target_type and target_id = new.target_id;
  if n >= 3 then                                                        -- 자동 숨김 기준: 서로 다른 신고자 3명
    if new.target_type = 'group' then update public.groups set hidden = true where id = new.target_id::uuid;
    elsif new.target_type = 'message' then update public.group_messages set hidden = true where id = new.target_id::bigint;
    elsif new.target_type = 'comment' then update public.group_comments set hidden = true where id = new.target_id::uuid;
    else update public.profiles set hidden = true where user_id = new.target_id::uuid; end if;
  end if;
  return null;
end $$;
drop trigger if exists trg_after_report on public.reports;
create trigger trg_after_report after insert on public.reports for each row execute function public.after_report();

-- 숨김/차단을 반영하도록 읽기 정책 교체
drop policy if exists "groups select" on public.groups;
create policy "groups select" on public.groups for select to authenticated using (
  owner_id = auth.uid() or (not hidden and not public.i_blocked(owner_id))
);
drop policy if exists "gmsg select" on public.group_messages;
create policy "gmsg select" on public.group_messages for select to authenticated using (
  public.is_group_member(group_id) and (author_id = auth.uid() or (not hidden and not public.i_blocked(author_id)))
);
drop policy if exists "gc select" on public.group_comments;
create policy "gc select" on public.group_comments for select to authenticated using (
  public.is_group_member(group_id) and (author_id = auth.uid() or (not hidden and not public.i_blocked(author_id)))
);
drop policy if exists "profiles select" on public.profiles;
create policy "profiles select" on public.profiles for select to authenticated using (
  user_id = auth.uid()
  or (not hidden and not public.i_blocked(user_id) and (
        is_public
        or exists (select 1 from public.mate_links l where l.kind = 'request' and l.from_user = profiles.user_id and l.to_user = auth.uid())
        or exists (select 1 from public.mate_links l where l.kind = 'request' and l.status = 'accepted' and l.to_user = profiles.user_id and l.from_user = auth.uid())))
);
-- 나를 차단한 사람에게는 신청/참여 불가
drop policy if exists "links insert" on public.mate_links;
create policy "links insert" on public.mate_links for insert to authenticated with check (
  from_user = auth.uid() and status = 'pending'
  and not public.blocked_by(to_user)
  and exists (select 1 from public.profiles me where me.user_id = auth.uid() and me.is_public and not me.hidden)
  and exists (select 1 from public.profiles p where p.user_id = to_user and p.is_public and not p.hidden)
  and (kind = 'interest' or (select count(*) from public.mate_links m
        where m.from_user = auth.uid() and m.kind = 'request' and m.status = 'pending') < 10)
);
drop policy if exists "gm insert" on public.group_members;
create policy "gm insert" on public.group_members for insert to authenticated with check (
  user_id = auth.uid()
  and exists (select 1 from public.groups g where g.id = group_id and g.status = 'open' and g.owner_id <> auth.uid() and not g.hidden and not public.blocked_by(g.owner_id))
  and (select count(*) from public.group_members m where m.user_id = auth.uid()) < 20
);
-- hidden 컬럼은 클라이언트가 건드릴 수 없게 컬럼 권한을 좁힌다
revoke insert, update on public.profiles from authenticated, anon;
grant insert (user_id, nickname, bio, is_public, cats, tags, record_count, updated_at) on public.profiles to authenticated;
grant update (nickname, bio, is_public, cats, tags, record_count, updated_at) on public.profiles to authenticated;
revoke insert, update on public.group_messages, public.group_comments from authenticated, anon;
grant insert (group_id, author_id, nickname, body) on public.group_messages, public.group_comments to authenticated;

-- 금칙어: 서버에서 최종 차단합니다(앱도 같은 목록으로 미리 안내). 목록은 SQL Editor에서 직접 추가/삭제하세요.
create table if not exists public.blocked_words (word text primary key check (word = lower(word) and char_length(word) between 1 and 30));
alter table public.blocked_words enable row level security;            -- 정책 없음 = 클라이언트 접근 불가
insert into public.blocked_words (word) values
  ('시발'), ('씨발'), ('병신'), ('개새끼'), ('지랄'), ('좆'), ('섹스'), ('카지노'), ('토토사이트'), ('대출문의'), ('불법도박')
  on conflict do nothing;

create or replace function public.norm_text(t text) returns text
language sql immutable as $$ select lower(regexp_replace(coalesce(t, ''), '[\s\.\-_·,!?~*^]+', '', 'g')) $$;

create or replace function public.check_banned_words() returns trigger
language plpgsql security definer set search_path = public as $$
declare j jsonb := to_jsonb(new); o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end; c text;
begin
  foreach c in array tg_argv loop
    if tg_op = 'UPDATE' and (o->>c) is not distinct from (j->>c) then continue; end if;     -- 바뀐 필드만 검사
    if exists (select 1 from public.blocked_words w where position(w.word in public.norm_text(j->>c)) > 0) then
      raise exception 'banned_word' using errcode = 'P0451';
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists trg_banned on public.groups;
create trigger trg_banned before insert or update on public.groups for each row execute function public.check_banned_words('title', 'description', 'owner_nickname', 'notice', 'tags');
drop trigger if exists trg_banned on public.group_messages;
create trigger trg_banned before insert on public.group_messages for each row execute function public.check_banned_words('body', 'nickname');
drop trigger if exists trg_banned on public.group_comments;
create trigger trg_banned before insert on public.group_comments for each row execute function public.check_banned_words('body', 'nickname');
drop trigger if exists trg_banned on public.group_proposals;
create trigger trg_banned before insert on public.group_proposals for each row execute function public.check_banned_words('place', 'note', 'nickname');
drop trigger if exists trg_banned on public.group_members;
create trigger trg_banned before insert on public.group_members for each row execute function public.check_banned_words('nickname');
drop trigger if exists trg_banned on public.profiles;
create trigger trg_banned before insert or update on public.profiles for each row execute function public.check_banned_words('nickname', 'bio');
drop trigger if exists trg_banned on public.user_blocks;

-- ───────── 7) 알림 (DB 트리거가 만들고, 앱은 읽기만 합니다) ─────────
create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('join', 'formed', 'notice', 'confirmed', 'chat', 'proposal', 'mate_request', 'mate_accepted')),
  group_id uuid references public.groups(id) on delete cascade,
  title text not null,
  body text not null default '',
  count int not null default 1,                                  -- 채팅은 안 읽은 알림 1개에 묶어서 개수만 올림
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
create unique index if not exists notifications_chat_unread on public.notifications (user_id, group_id) where kind = 'chat' and read_at is null;
alter table public.notifications enable row level security;
drop policy if exists "notif select" on public.notifications;
create policy "notif select" on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists "notif update" on public.notifications;
create policy "notif update" on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "notif delete" on public.notifications;
create policy "notif delete" on public.notifications for delete to authenticated using (user_id = auth.uid());
revoke all on public.notifications from anon, authenticated;
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;          -- 읽음 처리만 가능

-- 알림 보내기: 나를 차단한 사람이 행위자면 보내지 않는다. 60일 지난 알림은 정리.
create or replace function public.push_notification(p_user uuid, p_actor uuid, p_kind text, p_group uuid, p_title text, p_body text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_user is null or p_user = p_actor then return; end if;
  if p_actor is not null and exists (select 1 from public.user_blocks b where b.blocker = p_user and b.blocked = p_actor) then return; end if;
  if p_kind = 'chat' then
    insert into public.notifications as n (user_id, kind, group_id, title, body) values (p_user, 'chat', p_group, p_title, p_body)
    on conflict (user_id, group_id) where kind = 'chat' and read_at is null
    do update set count = n.count + 1, created_at = now(), body = excluded.body;
  else
    insert into public.notifications (user_id, kind, group_id, title, body) values (p_user, p_kind, p_group, p_title, p_body);
  end if;
  delete from public.notifications where user_id = p_user and created_at < now() - interval '60 days';
end $$;
revoke all on function public.push_notification(uuid, uuid, text, uuid, text, text) from public, anon, authenticated;

create or replace function public.notify_group_members(p_group uuid, p_actor uuid, p_kind text, p_title text, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select owner_id as u from public.groups where id = p_group
           union select user_id from public.group_members where group_id = p_group loop
    perform public.push_notification(r.u, p_actor, p_kind, p_group, p_title, p_body);
  end loop;
end $$;
revoke all on function public.notify_group_members(uuid, uuid, text, text, text) from public, anon, authenticated;

create or replace function public.trg_notify_join() returns trigger language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  select * into g from public.groups where id = new.group_id;
  perform public.push_notification(g.owner_id, new.user_id, 'join', g.id, g.title, new.nickname || ' 님이 참여했어요');
  return null;
end $$;
drop trigger if exists trg_notify_join on public.group_members;
create trigger trg_notify_join after insert on public.group_members for each row execute function public.trg_notify_join();

create or replace function public.trg_notify_group_update() returns trigger language plpgsql security definer set search_path = public as $$
declare was boolean := old.status = 'open' and old.min_members > 0 and old.member_count >= old.min_members;
        now_ boolean := new.status = 'open' and new.min_members > 0 and new.member_count >= new.min_members;
begin
  if now_ and not was then perform public.notify_group_members(new.id, null, 'formed', new.title, '최소 인원이 모여 모임이 성사됐어요! 🎉'); end if;
  if new.notice <> '' and new.notice is distinct from old.notice then perform public.notify_group_members(new.id, new.owner_id, 'notice', new.title, left(new.notice, 80)); end if;
  if new.confirmed_proposal_id is not null and new.confirmed_proposal_id is distinct from old.confirmed_proposal_id then
    perform public.notify_group_members(new.id, new.owner_id, 'confirmed', new.title, '일정이 확정됐어요. 공지·일정 탭을 확인해 보세요.');
  end if;
  return null;
end $$;
drop trigger if exists trg_notify_group_update on public.groups;
create trigger trg_notify_group_update after update on public.groups for each row execute function public.trg_notify_group_update();

create or replace function public.trg_notify_message() returns trigger language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  select * into g from public.groups where id = new.group_id;
  perform public.notify_group_members(new.group_id, new.author_id, 'chat', g.title, new.nickname || ': ' || left(new.body, 40));
  return null;
end $$;
drop trigger if exists trg_notify_message on public.group_messages;
create trigger trg_notify_message after insert on public.group_messages for each row execute function public.trg_notify_message();

create or replace function public.trg_notify_proposal() returns trigger language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  select * into g from public.groups where id = new.group_id;
  perform public.push_notification(g.owner_id, new.author_id, 'proposal', g.id, g.title, new.nickname || ' 님이 일정을 제안했어요: ' || left(new.place, 20));
  return null;
end $$;
drop trigger if exists trg_notify_proposal on public.group_proposals;
create trigger trg_notify_proposal after insert on public.group_proposals for each row execute function public.trg_notify_proposal();

create or replace function public.trg_notify_mate() returns trigger language plpgsql security definer set search_path = public as $$
declare nick text;
begin
  if new.kind <> 'request' then return null; end if;
  if tg_op = 'INSERT' then
    select nickname into nick from public.profiles where user_id = new.from_user;
    perform public.push_notification(new.to_user, new.from_user, 'mate_request', null, '새 매칭 신청', coalesce(nick, '누군가') || ' 님이 매칭을 신청했어요');
  elsif new.status = 'accepted' and old.status is distinct from 'accepted' then
    select nickname into nick from public.profiles where user_id = new.to_user;
    perform public.push_notification(new.from_user, new.to_user, 'mate_accepted', null, '메이트가 됐어요', coalesce(nick, '상대') || ' 님이 신청을 수락했어요');
  end if;
  return null;
end $$;
drop trigger if exists trg_notify_mate on public.mate_links;
create trigger trg_notify_mate after insert or update on public.mate_links for each row execute function public.trg_notify_mate();

do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object or undefined_object then null;
end $$;

-- ───────── 8) 모임 정원 · 서버 검색/페이지네이션 ─────────
alter table public.groups add column if not exists max_members int not null default 0
  check (max_members between 0 and 200 and (max_members = 0 or max_members >= min_members));   -- 0 = 제한 없음
grant insert (owner_nickname, title, description, category, tags, min_members, max_members) on public.groups to authenticated;
grant update (title, description, category, tags, min_members, max_members, status, notice, notice_at, confirmed_proposal_id, updated_at) on public.groups to authenticated;

-- 정원: 모임 행을 잠그고 확인하므로 동시에 신청이 몰려도 정원을 넘지 않습니다.
create or replace function public.enforce_group_capacity() returns trigger
language plpgsql security definer set search_path = public as $$
declare g public.groups;
begin
  select * into g from public.groups where id = new.group_id for update;
  if found and g.max_members > 0 and g.member_count >= g.max_members then raise exception 'group_full' using errcode = 'P0409'; end if;
  return new;
end $$;
drop trigger if exists trg_group_capacity on public.group_members;
create trigger trg_group_capacity before insert on public.group_members for each row execute function public.enforce_group_capacity();

-- 개설자가 정원을 현재 참여자 수보다 작게 줄이지 못하게
create or replace function public.guard_group_max() returns trigger
language plpgsql as $$
begin
  if new.max_members > 0 and new.max_members < new.member_count then raise exception 'max_below_members' using errcode = 'P0409'; end if;
  return new;
end $$;
drop trigger if exists trg_guard_group_max on public.groups;
create trigger trg_guard_group_max before update of max_members on public.groups for each row execute function public.guard_group_max();

-- 목록 검색 + 키셋 페이지네이션 (RLS가 그대로 적용되는 invoker 함수). 다음 페이지는 마지막 행의 created_at/id를 넘깁니다.
create index if not exists groups_created_idx on public.groups (created_at desc, id desc);
create or replace function public.search_groups(
  p_q text default '', p_scope text default 'all', p_before timestamptz default null, p_before_id uuid default null, p_limit int default 20)
returns setof public.groups language sql stable security invoker set search_path = public as $$
  select g.* from public.groups g
  where (p_before is null or (g.created_at, g.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
    and (coalesce(p_q, '') = ''
         or g.title ilike '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'
         or g.category = p_q
         or exists (select 1 from unnest(g.tags) t where t ilike '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
    and case p_scope
          when 'owned' then g.owner_id = auth.uid()
          when 'mine' then g.owner_id = auth.uid() or exists (select 1 from public.group_members m where m.group_id = g.id and m.user_id = auth.uid())
          else true end
  order by g.created_at desc, g.id desc
  limit least(greatest(coalesce(p_limit, 20), 1), 50)
$$;
revoke all on function public.search_groups(text, text, timestamptz, uuid, int) from public, anon;
grant execute on function public.search_groups(text, text, timestamptz, uuid, int) to authenticated;

-- 실시간 채팅 (Realtime은 RLS를 따릅니다: 멤버만 수신)
do $$ begin
  alter publication supabase_realtime add table public.group_messages;
exception when duplicate_object or undefined_object then null;
end $$;


-- ===== 내가 등록한 취미 (사전에 없는 취미를 개인 사전에 추가) =====
create table if not exists public.user_hobbies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 30),
  db_category text not null check (char_length(db_category) between 1 and 40),
  subcategory text check (subcategory is null or char_length(subcategory) <= 20),
  created_at timestamptz not null default now(),
  unique (user_id, name)
);
alter table public.user_hobbies enable row level security;
drop policy if exists "user_hobbies own select" on public.user_hobbies;
drop policy if exists "user_hobbies own insert" on public.user_hobbies;
drop policy if exists "user_hobbies own delete" on public.user_hobbies;
create policy "user_hobbies own select" on public.user_hobbies for select to authenticated using (user_id = auth.uid());
create policy "user_hobbies own insert" on public.user_hobbies for insert to authenticated with check (user_id = auth.uid());
create policy "user_hobbies own delete" on public.user_hobbies for delete to authenticated using (user_id = auth.uid());
revoke all on public.user_hobbies from anon;
grant select, insert, delete on public.user_hobbies to authenticated;
create or replace function public.limit_user_hobbies() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.user_hobbies where user_id = new.user_id) >= 50 then
    raise exception 'hobby_limit' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists trg_limit_hobbies on public.user_hobbies;
create trigger trg_limit_hobbies before insert on public.user_hobbies for each row execute function public.limit_user_hobbies();
drop trigger if exists trg_banned on public.user_hobbies;
create trigger trg_banned before insert on public.user_hobbies for each row execute function public.check_banned_words('name', 'subcategory');

-- ============================================================
-- 5단계: 이달의 취미(익명 집계) + 메이트 검색·인기·유사 후보
-- ============================================================
alter table public.records add column if not exists hobby text;     -- 취미 사전과 맞춘 취미 이름 (집계용)
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'records_hobby_chk') then
    alter table public.records add constraint records_hobby_chk check (hobby is null or char_length(hobby) <= 40);
  end if;
end $$;
create index if not exists records_hobby_date_idx on public.records (activity_date, hobby) where hobby is not null;

-- 이달의 취미: 이번 달(한국 시간) 기록을 취미별로 익명 집계. 서로 다른 3명 이상이 즐긴 취미만 반환(개인 식별 방지).
-- 반환: 즐긴 사람 수(users), 기록 수(records), 지난달 사람 수(prev_users). 개인·기록 내용은 나오지 않습니다.
create or replace function public.monthly_hobbies(p_min_users int default 3, p_limit int default 30)
returns table (hobby text, category text, users bigint, records bigint, prev_users bigint)
language sql stable security definer set search_path = public as $$
  with b as (select date_trunc('month', now() at time zone 'Asia/Seoul')::date as m),
  cur as (
    select r.hobby, mode() within group (order by r.category) as category, count(distinct r.user_id) as users, count(*) as records
    from public.records r, b
    where r.hobby is not null and r.user_id is not null and r.activity_date >= b.m and r.activity_date < (b.m + interval '1 month')::date
    group by r.hobby),
  prv as (
    select r.hobby, count(distinct r.user_id) as users
    from public.records r, b
    where r.hobby is not null and r.user_id is not null and r.activity_date >= (b.m - interval '1 month')::date and r.activity_date < b.m
    group by r.hobby)
  select c.hobby, c.category, c.users, c.records, coalesce(p.users, 0)
  from cur c left join prv p on p.hobby = c.hobby
  where auth.uid() is not null and c.users >= greatest(coalesce(p_min_users, 3), 3)
  order by c.users desc, c.records desc, c.hobby
  limit least(greatest(coalesce(p_limit, 30), 1), 50)
$$;
revoke all on function public.monthly_hobbies(int, int) from public, anon;
grant execute on function public.monthly_hobbies(int, int) to authenticated;

-- 카테고리별 인기 메이트: 공개 프로필 중 해당 카테고리 기록이 많은 순 (RLS 그대로 적용: 숨김·차단 제외)
create or replace function public.popular_mates(p_category text, p_limit int default 20)
returns setof public.profiles language sql stable security invoker set search_path = public as $$
  select p.* from public.profiles p
  where p.is_public and p.user_id <> auth.uid() and jsonb_typeof(p.cats -> p_category) = 'number'
  order by case when jsonb_typeof(p.cats -> p_category) = 'number' then (p.cats ->> p_category)::numeric else 0 end desc, p.record_count desc, p.updated_at desc
  limit least(greatest(coalesce(p_limit, 20), 1), 50)
$$;
grant execute on function public.popular_mates(text, int) to authenticated;

-- 유사 메이트 후보: 나와 같은 카테고리를 하나라도 가진 공개 프로필 (유사도 순위는 앱에서 계산)
create or replace function public.similar_pool(p_cats text[], p_limit int default 100)
returns setof public.profiles language sql stable security invoker set search_path = public as $$
  select p.* from public.profiles p
  where p.is_public and p.user_id <> auth.uid() and p.cats ?| coalesce(p_cats, '{}')
  order by p.record_count desc, p.updated_at desc
  limit least(greatest(coalesce(p_limit, 100), 1), 200)
$$;
grant execute on function public.similar_pool(text[], int) to authenticated;

-- 이름(닉네임) 검색: 정확히 일치 > 앞부분 일치 > 포함 순
create or replace function public.search_mates(p_q text, p_limit int default 30)
returns setof public.profiles language sql stable security invoker set search_path = public as $$
  select p.* from public.profiles p
  where p.is_public and p.user_id <> auth.uid() and char_length(trim(coalesce(p_q, ''))) >= 1
    and p.nickname ilike '%' || replace(replace(replace(trim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%'
  order by (lower(p.nickname) = lower(trim(p_q))) desc,
           (p.nickname ilike replace(replace(replace(trim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%') desc,
           p.record_count desc
  limit least(greatest(coalesce(p_limit, 30), 1), 50)
$$;
grant execute on function public.search_mates(text, int) to authenticated;

-- ═════════════════ 9) 1:1 채팅 · 신고 관리(관리자) · 계정 삭제 ═════════════════

-- 서로 메이트(매칭 신청이 수락됨)인지 판별
create or replace function public.is_mate(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.mate_links l where l.kind = 'request' and l.status = 'accepted'
    and ((l.from_user = auth.uid() and l.to_user = other) or (l.from_user = other and l.to_user = auth.uid())));
$$;
revoke all on function public.is_mate(uuid) from public, anon;
grant execute on function public.is_mate(uuid) to authenticated;

-- 1:1 메시지: 서로 메이트인 사이에서만 보낼 수 있고, 차단하면 막힙니다.
create table if not exists public.dm_messages (
  id bigint generated always as identity primary key,
  from_user uuid not null default auth.uid() references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  hidden boolean not null default false,
  check (from_user <> to_user)
);
create index if not exists dm_pair_idx on public.dm_messages (from_user, to_user, id);
create index if not exists dm_inbox_idx on public.dm_messages (to_user, from_user, id);
alter table public.dm_messages enable row level security;
drop policy if exists "dm select" on public.dm_messages;
create policy "dm select" on public.dm_messages for select to authenticated using (
  from_user = auth.uid() or (to_user = auth.uid() and not hidden and not public.i_blocked(from_user))
);
drop policy if exists "dm insert" on public.dm_messages;
create policy "dm insert" on public.dm_messages for insert to authenticated with check (
  from_user = auth.uid() and public.is_mate(to_user) and not public.blocked_by(to_user) and not public.i_blocked(to_user)
);
drop policy if exists "dm read" on public.dm_messages;
create policy "dm read" on public.dm_messages for update to authenticated using (to_user = auth.uid()) with check (to_user = auth.uid());
drop policy if exists "dm delete" on public.dm_messages;
create policy "dm delete" on public.dm_messages for delete to authenticated using (from_user = auth.uid());
revoke all on public.dm_messages from anon, authenticated;
grant select, delete on public.dm_messages to authenticated;
grant insert (to_user, body) on public.dm_messages to authenticated;
grant update (read_at) on public.dm_messages to authenticated;               -- 받은 사람은 읽음 표시만 가능

drop trigger if exists trg_banned on public.dm_messages;
create trigger trg_banned before insert on public.dm_messages for each row execute function public.check_banned_words('body');

-- 도배 방지: 1분에 20개
create or replace function public.throttle_dm() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.dm_messages where from_user = new.from_user and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'too_fast' using errcode = 'P0429';
  end if;
  return new;
end $$;
drop trigger if exists trg_throttle_dm on public.dm_messages;
create trigger trg_throttle_dm before insert on public.dm_messages for each row execute function public.throttle_dm();

-- 대화 목록: 상대별 마지막 메시지 + 안 읽은 개수 (RLS가 그대로 적용됩니다)
create or replace function public.dm_threads(p_limit int default 50)
returns table (peer uuid, last_body text, last_at timestamptz, last_from uuid, unread int)
language sql stable security invoker set search_path = public as $$
  with m as (
    select d.*, case when d.from_user = auth.uid() then d.to_user else d.from_user end as other
    from public.dm_messages d where d.from_user = auth.uid() or d.to_user = auth.uid())
  select other, (array_agg(body order by id desc))[1], max(created_at), (array_agg(from_user order by id desc))[1],
         (count(*) filter (where to_user = auth.uid() and read_at is null))::int
  from m group by other order by max(created_at) desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
$$;
grant execute on function public.dm_threads(int) to authenticated;

-- 알림: 1:1 메시지는 보낸 사람별로 안 읽은 알림 1개에 묶습니다
alter table public.notifications add column if not exists peer uuid;
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('join', 'formed', 'notice', 'confirmed', 'chat', 'proposal', 'mate_request', 'mate_accepted', 'dm'));
create unique index if not exists notifications_dm_unread on public.notifications (user_id, peer) where kind = 'dm' and read_at is null;
create or replace function public.trg_notify_dm() returns trigger language plpgsql security definer set search_path = public as $$
declare nick text;
begin
  if exists (select 1 from public.user_blocks b where b.blocker = new.to_user and b.blocked = new.from_user) then return null; end if;
  select nickname into nick from public.profiles where user_id = new.from_user;
  insert into public.notifications as n (user_id, kind, peer, title, body) values (new.to_user, 'dm', new.from_user, coalesce(nick, '메이트'), left(new.body, 40))
  on conflict (user_id, peer) where kind = 'dm' and read_at is null
  do update set count = n.count + 1, created_at = now(), body = excluded.body;
  return null;
end $$;
drop trigger if exists trg_notify_dm on public.dm_messages;
create trigger trg_notify_dm after insert on public.dm_messages for each row execute function public.trg_notify_dm();
do $$ begin
  alter publication supabase_realtime add table public.dm_messages;
exception when duplicate_object or undefined_object then null;
end $$;

-- ───── 신고 관리: 관리자 지정 계정만 ─────
-- 관리자 지정(SQL Editor에서 직접): insert into public.admins select id from auth.users where email = '내 이메일';
create table if not exists public.admins (user_id uuid primary key references auth.users(id) on delete cascade);
alter table public.admins enable row level security;
drop policy if exists "admins self" on public.admins;
create policy "admins self" on public.admins for select to authenticated using (user_id = auth.uid());
revoke all on public.admins from anon, authenticated;
grant select on public.admins to authenticated;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

alter table public.reports add column if not exists status text not null default 'open';
alter table public.reports drop constraint if exists reports_status_chk;
alter table public.reports add constraint reports_status_chk check (status in ('open', 'resolved', 'dismissed'));
alter table public.reports add column if not exists handled_by uuid references auth.users(id) on delete set null;
alter table public.reports add column if not exists handled_at timestamptz;
alter table public.reports drop constraint if exists reports_target_type_check;
alter table public.reports add constraint reports_target_type_check check (target_type in ('group', 'message', 'comment', 'profile', 'dm'));

-- 1:1 메시지 신고 지원 (받은 사람만 신고 가능, 신고하면 바로 가려짐)
create or replace function public.before_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_group uuid;
begin
  new.reporter := auth.uid();
  if new.target_type = 'group' then
    select owner_id into v_user from public.groups where id = new.target_id::uuid;
  elsif new.target_type = 'message' then
    select author_id, group_id into v_user, v_group from public.group_messages where id = new.target_id::bigint;
  elsif new.target_type = 'comment' then
    select author_id, group_id into v_user, v_group from public.group_comments where id = new.target_id::uuid;
  elsif new.target_type = 'dm' then
    select from_user into v_user from public.dm_messages where id = new.target_id::bigint and to_user = auth.uid();
  else
    select user_id into v_user from public.profiles where user_id = new.target_id::uuid and is_public;
  end if;
  if v_user is null then raise exception 'no_target' using errcode = 'P0404'; end if;
  if v_user = auth.uid() then raise exception 'self_report' using errcode = 'P0403'; end if;
  if v_group is not null and not public.is_group_member(v_group) then raise exception 'not_member' using errcode = '42501'; end if;
  new.target_user := v_user;
  return new;
end $$;
create or replace function public.after_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if new.target_type = 'dm' then update public.dm_messages set hidden = true where id = new.target_id::bigint; return null; end if;
  select count(distinct reporter) into n from public.reports where target_type = new.target_type and target_id = new.target_id;
  if n >= 3 then
    if new.target_type = 'group' then update public.groups set hidden = true where id = new.target_id::uuid;
    elsif new.target_type = 'message' then update public.group_messages set hidden = true where id = new.target_id::bigint;
    elsif new.target_type = 'comment' then update public.group_comments set hidden = true where id = new.target_id::uuid;
    else update public.profiles set hidden = true where user_id = new.target_id::uuid; end if;
  end if;
  return null;
end $$;

-- 신고 목록(대상별로 묶음). 관리자만 호출할 수 있습니다.
create or replace function public.admin_reports(p_status text default 'open', p_limit int default 50)
returns table (target_type text, target_id text, target_user uuid, target_nick text, preview text, n int, reasons text[], details text[],
               first_at timestamptz, last_at timestamptz, status text, hidden boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  with g as (
    select r.target_type tt, r.target_id tid, (array_agg(r.target_user))[1] tu, count(distinct r.reporter)::int cnt,
           array_agg(distinct r.reason) rs, coalesce(array_agg(distinct r.detail) filter (where r.detail <> ''), '{}') ds,
           min(r.created_at) f, max(r.created_at) l,
           case when bool_or(r.status = 'open') then 'open' else max(r.status) end st
    from public.reports r group by r.target_type, r.target_id)
  select g.tt, g.tid, g.tu, coalesce((select p.nickname from public.profiles p where p.user_id = g.tu), '(탈퇴 또는 없음)'),
    coalesce(case g.tt
      when 'group' then (select x.title || ' — ' || left(x.description, 80) from public.groups x where x.id = g.tid::uuid)
      when 'message' then (select left(x.body, 200) from public.group_messages x where x.id = g.tid::bigint)
      when 'comment' then (select left(x.body, 200) from public.group_comments x where x.id = g.tid::uuid)
      when 'dm' then (select left(x.body, 200) from public.dm_messages x where x.id = g.tid::bigint)
      else (select x.nickname || ' — ' || left(x.bio, 80) from public.profiles x where x.user_id = g.tid::uuid) end, '(삭제됨)'),
    g.cnt, g.rs, g.ds, g.f, g.l, g.st,
    coalesce(case g.tt
      when 'group' then (select x.hidden from public.groups x where x.id = g.tid::uuid)
      when 'message' then (select x.hidden from public.group_messages x where x.id = g.tid::bigint)
      when 'comment' then (select x.hidden from public.group_comments x where x.id = g.tid::uuid)
      when 'dm' then (select x.hidden from public.dm_messages x where x.id = g.tid::bigint)
      else (select x.hidden from public.profiles x where x.user_id = g.tid::uuid) end, false)
  from g
  where (p_status = 'open' and g.st = 'open') or (p_status <> 'open' and g.st <> 'open')
  order by g.l desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
end $$;
revoke all on function public.admin_reports(text, int) from public, anon;
grant execute on function public.admin_reports(text, int) to authenticated;

-- 처리: hide(가리기) / hide_user(작성자 프로필·모임까지 가리기) / restore(복구) / dismiss(문제 없음)
create or replace function public.admin_resolve(p_type text, p_id text, p_action text)
returns void language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_action not in ('hide', 'hide_user', 'restore', 'dismiss') then raise exception 'bad_action' using errcode = '22023'; end if;
  select (array_agg(target_user))[1] into v_user from public.reports where target_type = p_type and target_id = p_id;
  if not found or not exists (select 1 from public.reports where target_type = p_type and target_id = p_id) then raise exception 'no_report' using errcode = 'P0404'; end if;
  if p_action in ('hide', 'hide_user', 'restore') then
    if p_type = 'group' then update public.groups set hidden = (p_action <> 'restore') where id = p_id::uuid;
    elsif p_type = 'message' then update public.group_messages set hidden = (p_action <> 'restore') where id = p_id::bigint;
    elsif p_type = 'comment' then update public.group_comments set hidden = (p_action <> 'restore') where id = p_id::uuid;
    elsif p_type = 'dm' then update public.dm_messages set hidden = (p_action <> 'restore') where id = p_id::bigint;
    else update public.profiles set hidden = (p_action <> 'restore') where user_id = p_id::uuid; end if;
  end if;
  if p_action = 'hide_user' and v_user is not null then
    update public.profiles set hidden = true where user_id = v_user;
    update public.groups set hidden = true where owner_id = v_user;
  end if;
  update public.reports set status = case when p_action in ('hide', 'hide_user') then 'resolved' else 'dismissed' end,
         handled_by = auth.uid(), handled_at = now()
   where target_type = p_type and target_id = p_id and status = 'open';
end $$;
revoke all on function public.admin_resolve(text, text, text) from public, anon;
grant execute on function public.admin_resolve(text, text, text) to authenticated;

-- ───── 계정 삭제: 내 계정을 지우면 기록·프로필·메이트·모임·채팅·알림·차단·신고가 연쇄로 모두 삭제됩니다 ─────
-- (사진 파일은 앱이 먼저 Storage API로 지웁니다)
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.records where user_id = auth.uid();          -- records·ai_usage는 auth.users 외래키가 없어 직접 지웁니다
  delete from public.ai_usage where user_id = auth.uid();
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ═════════════════ 10) 테이블 권한 보강 ═════════════════
-- 새 Supabase 프로젝트는 public 테이블에 로그인 사용자(authenticated) 권한을 자동으로 주지 않을 수 있습니다.
-- ("permission denied for table profiles" / Hint: GRANT SELECT ON public.profiles TO authenticated)
-- 아래는 앱이 쓰는 만큼만 명시적으로 허용합니다. 어떤 행을 볼 수 있는지는 위의 RLS 정책이 그대로 결정합니다.
-- (기존에 열어 둔 컬럼 단위 권한은 건드리지 않습니다. 여러 번 실행해도 안전합니다.)
grant select, insert, update, delete on public.records to authenticated;
grant select on public.profiles to authenticated;
grant select, insert, delete on public.mate_links to authenticated;
grant select, insert, delete on public.group_members, public.group_proposals, public.group_votes, public.user_blocks to authenticated;
grant select, delete on public.group_messages, public.group_comments to authenticated;
