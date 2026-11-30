insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000000000d','d@x'),('00000000-0000-0000-0000-00000000000e','e@x'),('00000000-0000-0000-0000-00000000000f','f@x') on conflict do nothing;
\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
\set D '''00000000-0000-0000-0000-00000000000d'''
\set E '''00000000-0000-0000-0000-00000000000e'''
\set F '''00000000-0000-0000-0000-00000000000f'''
delete from groups where id='22222222-0000-0000-0000-000000000001';
insert into groups(id,owner_id,owner_nickname,title) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000a','에이','모더');
insert into group_members(group_id,user_id,nickname) select '22222222-0000-0000-0000-000000000001',u,'n' from unnest(array['00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-00000000000e']::uuid[]) u;
insert into group_messages(group_id,author_id,nickname,body) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','비','나쁜말');
create temp table mid as select id::text from group_messages where body='나쁜말';
\set G '''22222222-0000-0000-0000-000000000001'''
-- banned words
select test.chk('banned msg', test.run(:C,$$insert into group_messages(group_id,author_id,nickname,body) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000c','씨','너 시 발 뭐야')$$),'ERR:P0451');
select test.chk('banned title', test.run(:A,$$insert into groups(owner_nickname,title) values('a','카지노 같이')$$),'ERR:P0451');
select test.chk('banned nickname profile', test.run(:C,$$insert into profiles(nickname) values('병신')$$),'ERR:P0451');
select test.chk('clean msg ok', test.run(:D,$$insert into group_messages(group_id,author_id,nickname,body) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000d','디','안녕하세요')$$),'ok:1');
update groups set notice='시발' where id='22222222-0000-0000-0000-000000000001' and false;
select test.chk('close group w/ unchanged fields ok', test.run(:A,$$update groups set status='closed' where id='22222222-0000-0000-0000-000000000001'$$),'ok:1');
select test.chk('reopen', test.run(:A,$$update groups set status='open' where id='22222222-0000-0000-0000-000000000001'$$),'ok:1');
-- reports
select test.chk('non member cannot report msg', test.run(:F, format($$insert into reports(target_type,target_id,reason) select 'message','%s','abuse'$$, (select id from mid))),'ERR:42501');
select test.chk('author cannot self-report', test.run(:B, format($$insert into reports(target_type,target_id,reason) select 'message','%s','abuse'$$, (select id from mid))),'ERR:P0403');
select test.chk('bogus target', test.run(:C, $$insert into reports(target_type,target_id,reason) values('message','999999','abuse')$$),'ERR:P0404');
select test.chk('cannot spoof target_user', test.run(:C, format($$insert into reports(target_type,target_id,reason,target_user) select 'message','%s','abuse','00000000-0000-0000-0000-00000000000a'$$, (select id from mid))),'ERR:42501');
select test.chk('C reports', test.run(:C, format($$insert into reports(target_type,target_id,reason) select 'message','%s','abuse'$$, (select id from mid))),'ok:1');
select test.chk('C dup report 23505', test.run(:C, format($$insert into reports(target_type,target_id,reason) select 'message','%s','abuse'$$, (select id from mid))),'ERR:23505');
select test.chk('target_user set by server', (select target_user::text from reports limit 1),'00000000-0000-0000-0000-00000000000b');
select test.chk('2 reports: still visible', test.cnt(:D, format($$select * from group_messages where id=%s$$,(select id from mid))),'1') where false;
select test.chk('D reports', test.run(:D, format($$insert into reports(target_type,target_id,reason) select 'message','%s','spam'$$, (select id from mid))),'ok:1');
select test.chk('2 reports: visible to E', test.cnt(:E, format($$select * from group_messages where id=%s$$,(select id from mid))),'1');
select test.chk('E reports -> hidden', test.run(:E, format($$insert into reports(target_type,target_id,reason) select 'message','%s','spam'$$, (select id from mid))),'ok:1');
select test.chk('3 reports: hidden from C', test.cnt(:C, format($$select * from group_messages where id=%s$$,(select id from mid))),'0');
select test.chk('3 reports: author still sees', test.cnt(:B, format($$select * from group_messages where id=%s$$,(select id from mid))),'1');
select test.chk('reporter sees only own reports', test.cnt(:C,'select * from reports'),'1');
select test.chk('non reporter sees no reports', test.cnt(:A,'select * from reports'),'0');
select test.chk('cannot unhide own msg', test.run(:B,$$update group_messages set hidden=false$$),'ERR:42501');
select test.chk('cannot insert hidden=true col', test.run(:B,$$insert into group_messages(group_id,author_id,nickname,body,hidden) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','b','x',false)$$),'ERR:42501');
select test.chk('cannot unhide own profile', test.run(:B,$$update profiles set hidden=false$$),'ERR:42501');
select test.chk('profile normal update ok', test.run(:B,$$update profiles set bio='hi'$$),'ok:1');
select test.chk('profile upsert ok', test.run(:B,$$insert into profiles(user_id,nickname,bio,is_public) values('00000000-0000-0000-0000-00000000000b','비','x',true) on conflict (user_id) do update set bio=excluded.bio$$),'ok:1');
-- group report -> hide from list
insert into group_members(group_id,user_id,nickname) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000f','f') on conflict do nothing;
select test.chk('3 report group', (select string_agg(test.run(u, $$insert into reports(target_type,target_id,reason) values('group','22222222-0000-0000-0000-000000000001','spam')$$),',') from unnest(array[:C,:D,:E]::uuid[]) u),'ok:1,ok:1,ok:1');
select test.chk('hidden group not listed', test.cnt(:F,$$select * from groups where id='22222222-0000-0000-0000-000000000001'$$),'0');
select test.chk('hidden group visible to owner', test.cnt(:A,$$select * from groups where id='22222222-0000-0000-0000-000000000001'$$),'1');
select test.chk('hidden group: new join denied', test.run(:F,$$insert into group_members(group_id,nickname) values('22222222-0000-0000-0000-000000000001','f')$$),'ERR:42501');
-- blocks
select test.chk('C blocks B', test.run(:C,$$insert into user_blocks(blocked,nickname) values('00000000-0000-0000-0000-00000000000b','비')$$),'ok:1');
select test.chk('self block denied', test.run(:C,$$insert into user_blocks(blocked) values('00000000-0000-0000-0000-00000000000c')$$),'ERR:23514');
select test.chk('A cannot see C blocks', test.cnt(:A,'select * from user_blocks'),'0');
select test.chk('C sees own blocks', test.cnt(:C,'select * from user_blocks'),'1');
select test.chk('B cannot delete C block', test.run(:B,$$delete from user_blocks$$),'ok:0');
select test.chk('blocked B profile hidden from C', test.cnt(:C,$$select * from profiles where user_id='00000000-0000-0000-0000-00000000000b'$$),'0');
select test.chk('B still sees C profile', test.cnt(:B,$$select * from profiles where user_id='00000000-0000-0000-0000-00000000000c'$$),'1');
select test.chk('B cannot request C (blocked_by)', test.run(:B,$$insert into mate_links(to_user,kind) values('00000000-0000-0000-0000-00000000000c','request')$$),'ERR:42501');
select pg_sleep(1.2);
insert into group_messages(group_id,author_id,nickname,body) values('22222222-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','비','차단테스트');
select test.chk('C no longer sees B msgs', test.cnt(:C,$$select * from group_messages where author_id='00000000-0000-0000-0000-00000000000b'$$),'0');
select test.chk('D still sees B msgs', test.cnt(:D,$$select * from group_messages where author_id='00000000-0000-0000-0000-00000000000b' and not hidden$$),'1');
select test.chk('unblock', test.run(:C,$$delete from user_blocks$$),'ok:1');
select test.chk('B msg visible again', test.cnt(:C,$$select * from group_messages where body='차단테스트'$$),'1');
select test.chk('blocks clear mate_links', (select count(*)::text from mate_links where from_user='00000000-0000-0000-0000-00000000000c' and to_user='00000000-0000-0000-0000-00000000000b'),'0');
