create schema if not exists test;
drop table if exists test.res; create table test.res(n serial, name text, got text, want text);
create or replace function test.run(uid uuid, q text) returns text language plpgsql as $$
declare c bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text,''), true);
  set local role authenticated;
  execute q; get diagnostics c = row_count;
  reset role; return 'ok:'||c;
exception when others then reset role; return 'ERR:'||sqlstate;
end $$;
create or replace function test.cnt(uid uuid, q text) returns text language plpgsql as $$
declare c bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text,''), true);
  set local role authenticated;
  execute 'select count(*) from ('||q||') s' into c;
  reset role; return c::text;
exception when others then reset role; return 'ERR:'||sqlstate;
end $$;
create or replace function test.chk(name text, got text, want text) returns void language sql as $$ insert into test.res(name,got,want) values(name,got,want) $$;
create or replace function test.val(uid uuid, q text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text,''), true);
  set local role authenticated;
  execute 'select ('||q||')::text' into v;
  reset role; return v;
exception when others then reset role; return 'ERR:'||sqlstate;
end $$;
