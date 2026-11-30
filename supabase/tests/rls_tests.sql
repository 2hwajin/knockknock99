truncate public.records, storage.objects; truncate auth.users cascade; truncate public.ai_usage;
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000000000a','a@x'),('00000000-0000-0000-0000-00000000000b','b@x'),('00000000-0000-0000-0000-00000000000c','c@x');
\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
-- records
select test.chk('A records insert', test.run(:A, $$insert into records(client_record_id,activity_date,keywords) values('r1','2026-01-01','도자기')$$), 'ok:1');
select test.chk('B cannot see A records', test.cnt(:B,'select * from records'), '0');
select test.chk('A sees own', test.cnt(:A,'select * from records'), '1');
select test.chk('B cannot insert as A', test.run(:B, $$insert into records(client_record_id,activity_date,keywords,user_id) values('r2','2026-01-01','x','00000000-0000-0000-0000-00000000000a')$$), 'ERR:42501');
select test.chk('B cannot update A', test.run(:B, $$update records set keywords='hack' where client_record_id='r1'$$), 'ok:0');
select test.chk('B cannot delete A', test.run(:B, $$delete from records where client_record_id='r1'$$), 'ok:0');
-- quota
-- storage
insert into storage.buckets(id,name) values('photos','photos') on conflict do nothing;
select test.chk('A upload own folder', test.run(:A, $$insert into storage.objects(bucket_id,name) values('photos','00000000-0000-0000-0000-00000000000a/r1.jpg')$$), 'ok:1');
select test.chk('B upload into A folder denied', test.run(:B, $$insert into storage.objects(bucket_id,name) values('photos','00000000-0000-0000-0000-00000000000a/r2.jpg')$$), 'ERR:42501');
select test.chk('B cannot read A photo', test.cnt(:B,'select * from storage.objects'), '0');
select test.chk('A reads own photo', test.cnt(:A,'select * from storage.objects'), '1');
select test.chk('B cannot delete A photo', test.run(:B, $$delete from storage.objects where bucket_id='photos'$$), 'ok:0');

select test.chk('quota 10 pass', (select count(*) filter (where test.val(:A,'(select allowed from consume_ai_quota(''recommend''))')='true')::text from generate_series(1,10)), '10');
select test.chk('quota 11th denied', test.val(:A,'(select allowed from consume_ai_quota(''recommend''))'), 'false');
select test.chk('quota B independent', test.val(:B,'(select allowed from consume_ai_quota(''recommend''))'), 'true');
select test.chk('quota unknown fn denied', test.val(:B,'(select allowed from consume_ai_quota(''evil''))'), 'false');
select test.chk('ai_usage direct read denied', test.cnt(:A,'select * from ai_usage'), '0');
select test.chk('ai_usage direct write denied', test.run(:A,$$update ai_usage set count=0$$), 'ok:0');
select test.chk('ai_usage direct insert denied', test.run(:A,$$insert into ai_usage values('00000000-0000-0000-0000-00000000000a','recommend',current_date,0)$$), 'ERR:42501');
-- profiles & mates
select test.chk('A private profile', test.run(:A, $$insert into profiles(nickname,is_public) values('에이',false)$$), 'ok:1');
select test.chk('B public profile', test.run(:B, $$insert into profiles(nickname,is_public) values('비',true)$$), 'ok:1');
select test.chk('C public profile', test.run(:C, $$insert into profiles(nickname,is_public) values('씨',true)$$), 'ok:1');
select test.chk('B cannot insert profile for A', test.run(:B, $$insert into profiles(user_id,nickname) values('00000000-0000-0000-0000-00000000000a','x')$$), 'ERR:42501');
select test.chk('C sees B public, not A private', test.cnt(:C,'select * from profiles'), '2');
select test.chk('A (private) cannot request B', test.run(:A, $$insert into mate_links(to_user,kind) values('00000000-0000-0000-0000-00000000000b','request')$$), 'ERR:42501');
select test.chk('C requests B', test.run(:C, $$insert into mate_links(to_user,kind) values('00000000-0000-0000-0000-00000000000b','request')$$), 'ok:1');
select test.chk('A cannot see C->B link', test.cnt(:A,'select * from mate_links'), '0');
select test.chk('B sees request', test.cnt(:B,'select * from mate_links'), '1');
select test.chk('C cannot self-accept', test.run(:C, $$update mate_links set status='accepted'$$), 'ok:0');
select test.chk('B accept ok', test.run(:B, $$update mate_links set status='accepted'$$), 'ok:1');
select test.chk('B cannot rewrite from_user', test.run(:B, $$update mate_links set from_user='00000000-0000-0000-0000-00000000000a'$$), 'ERR:42501');
select test.chk('B cannot flip back to pending', test.run(:B, $$update mate_links set status='pending'$$), 'ERR:42501');
select test.chk('C cannot request self', test.run(:C, $$insert into mate_links(to_user,kind) values('00000000-0000-0000-0000-00000000000c','interest')$$), 'ERR:23514');
-- groups
select test.chk('A creates group', test.run(:A, $$insert into groups(owner_nickname,title) values('에이','도자기')$$), 'ok:1');
update groups set id='11111111-1111-1111-1111-111111111111';
select test.chk('C sees group list', test.cnt(:C,'select * from groups'), '1');
select test.chk('B cannot set member_count', test.run(:B, $$update groups set member_count=99$$), 'ERR:42501');
select test.chk('owner cannot set member_count', test.run(:A, $$update groups set member_count=99$$), 'ERR:42501');
select test.chk('A insert w/ member_count denied', test.run(:A, $$insert into groups(owner_nickname,title,member_count) values('a','t',50)$$), 'ERR:42501');
select test.chk('B cannot edit A group', test.run(:B, $$update groups set title='hack'$$), 'ok:0');
select test.chk('owner cannot join own', test.run(:A, $$insert into group_members(group_id,nickname) values('11111111-1111-1111-1111-111111111111','a')$$), 'ERR:42501');
select test.chk('B joins', test.run(:B, $$insert into group_members(group_id,nickname) values('11111111-1111-1111-1111-111111111111','비')$$), 'ok:1');
select test.chk('B cannot add C as member', test.run(:B, $$insert into group_members(group_id,user_id,nickname) values('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000c','c')$$), 'ERR:42501');
select test.chk('member_count=1', (select member_count::text from groups), '1');
select test.chk('B dup join -> 23505', test.run(:B, $$insert into group_members(group_id,nickname) values('11111111-1111-1111-1111-111111111111','비')$$), 'ERR:23505');
select test.chk('C (non member) sees no members', test.cnt(:C,'select * from group_members'), '0');
select test.chk('B sees members', test.cnt(:B,'select * from group_members'), '1');
select test.chk('C cannot read chat', test.cnt(:C,'select * from group_messages'), '0');
select test.chk('C cannot send chat', test.run(:C, $$insert into group_messages(group_id,nickname,body) values('11111111-1111-1111-1111-111111111111','c','hi')$$), 'ERR:42501');
select test.chk('B sends chat', test.run(:B, $$insert into group_messages(group_id,nickname,body) values('11111111-1111-1111-1111-111111111111','비','hi')$$), 'ok:1');
select test.chk('B 2nd chat <1s throttled', test.run(:B, $$insert into group_messages(group_id,nickname,body) values('11111111-1111-1111-1111-111111111111','비','hi2')$$), 'ERR:P0429');
select test.chk('B cannot spoof author', test.run(:B, $$insert into group_messages(group_id,author_id,nickname,body) values('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','a','x')$$), 'ERR:42501');
select test.chk('A (owner) reads chat', test.cnt(:A,'select * from group_messages'), '1');
select test.chk('B proposes', test.run(:B, $$insert into group_proposals(group_id,nickname,starts_at,place) values('11111111-1111-1111-1111-111111111111','비',now(),'홍대')$$), 'ok:1');
update group_proposals set id='22222222-2222-2222-2222-222222222222';--$$), 'ok:1');
select test.chk('C cannot vote', test.run(:C, $$insert into group_votes(proposal_id) values('22222222-2222-2222-2222-222222222222')$$), 'ERR:42501');
select test.chk('B votes', test.run(:B, $$insert into group_votes(proposal_id) values('22222222-2222-2222-2222-222222222222')$$), 'ok:1');
select test.chk('C cannot see votes', test.cnt(:C,'select * from group_votes'), '0');
select test.chk('C cannot comment', test.run(:C, $$insert into group_comments(group_id,nickname,body) values('11111111-1111-1111-1111-111111111111','c','x')$$), 'ERR:42501');
select test.chk('B cannot delete A msg/own only', test.run(:C, $$delete from group_messages$$), 'ok:0');
select test.chk('A kicks B', test.run(:A, $$delete from group_members where user_id='00000000-0000-0000-0000-00000000000b'$$), 'ok:1');
select test.chk('member_count back 0', (select member_count::text from groups), '0');
select test.chk('kicked B loses chat access', test.cnt(:B,'select * from group_messages'), '0');
select test.chk('A closes group', test.run(:A, $$update groups set status='closed'$$), 'ok:1');
select test.chk('closed: B cannot join', test.run(:B, $$insert into group_members(group_id,nickname) values('11111111-1111-1111-1111-111111111111','비')$$), 'ERR:42501');
select test.chk('A cannot chat in closed', test.run(:A, $$insert into group_messages(group_id,nickname,body) values('11111111-1111-1111-1111-111111111111','a','x')$$), 'ERR:42501');
-- owner limit 5 open
select test.chk('A creates 5 more open', (select count(*) filter (where test.run(:A, format($$insert into groups(owner_nickname,title) values('a','g%s')$$, g)) = 'ok:1')::text from generate_series(1,6) g), '5');
--, (select case when has_table_privilege('anon','public.records','select') then 'priv' else 'none' end), 'none');
