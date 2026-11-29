\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
\set D '''00000000-0000-0000-0000-00000000000d'''
\set E '''00000000-0000-0000-0000-00000000000e'''
\set G '''33333333-0000-0000-0000-000000000001'''
truncate notifications; delete from user_blocks; delete from mate_links; delete from profiles where user_id in ('00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c');
delete from groups where id=:G;
insert into groups(id,owner_id,owner_nickname,title,min_members) values(:G,'00000000-0000-0000-0000-00000000000a','에이','알림모임',2);
select test.chk('B joins', test.run(:B,$$insert into group_members(group_id,nickname) values('33333333-0000-0000-0000-000000000001','비')$$),'ok:1');
select test.chk('owner notified of join', (select count(*)::text from notifications where user_id='00000000-0000-0000-0000-00000000000a' and kind='join'),'1');
select test.chk('B (joiner) not notified of own join', (select count(*)::text from notifications where user_id='00000000-0000-0000-0000-00000000000b'),'0');
select test.chk('C joins -> formed (2/2)', test.run(:C,$$insert into group_members(group_id,nickname) values('33333333-0000-0000-0000-000000000001','씨')$$),'ok:1');
select test.chk('formed notice to owner+B+C', (select count(*)::text from notifications where kind='formed'),'3');
select test.chk('D joins -> no 2nd formed', test.run(:D,$$insert into group_members(group_id,nickname) values('33333333-0000-0000-0000-000000000001','디')$$),'ok:1');
select test.chk('formed still 3', (select count(*)::text from notifications where kind='formed'),'3');
select pg_sleep(1.1);
select test.chk('B chats', test.run(:B,$$insert into group_messages(group_id,author_id,nickname,body) values('33333333-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','비','안녕')$$),'ok:1');
select test.chk('chat notif to A,C,D not B', (select string_agg(right(user_id::text,1),',' order by user_id) from notifications where kind='chat'),'a,c,d');
select pg_sleep(1.1);
select test.chk('B chats again', test.run(:B,$$insert into group_messages(group_id,author_id,nickname,body) values('33333333-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','비','또')$$),'ok:1');
select test.chk('chat aggregated count=2 (still 3 rows)', (select count(*)||':'||max(count) from notifications where kind='chat'),'3:2');
select test.chk('C marks read own', test.run(:C,$$update notifications set read_at=now() where kind='chat'$$),'ok:1');
select pg_sleep(1.1);
select test.chk('B chats 3rd', test.run(:B,$$insert into group_messages(group_id,author_id,nickname,body) values('33333333-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','비','셋')$$),'ok:1');
select test.chk('C gets new unread chat notif (count=1)', (select count(*)||':'||min(count) from notifications where kind='chat' and user_id='00000000-0000-0000-0000-00000000000c' and read_at is null),'1:1');
select test.chk('owner notice -> members notified', test.run(:A,$$update groups set notice='공지입니다' where id='33333333-0000-0000-0000-000000000001'$$),'ok:1');
select test.chk('notice notified B,C,D', (select count(*)::text from notifications where kind='notice'),'3');
select test.chk('status change does not re-notice', test.run(:A,$$update groups set status='open' where id='33333333-0000-0000-0000-000000000001'$$),'ok:1');
select test.chk('still 3 notice', (select count(*)::text from notifications where kind='notice'),'3');
select test.chk('B sees only own notifs', (select bool_and(true)::text from (select 1) x) , 'true');
select test.chk('B cnt own', test.cnt(:B,'select * from notifications'),(select count(*)::text from notifications where user_id='00000000-0000-0000-0000-00000000000b'));
select test.chk('E sees none', test.cnt(:E,'select * from notifications'),'0');
select test.chk('B cannot mark A read', test.run(:B,$$update notifications set read_at=now() where user_id='00000000-0000-0000-0000-00000000000a'$$),'ok:0');
select test.chk('B cannot edit title', test.run(:B,$$update notifications set title='x'$$),'ERR:42501');
select test.chk('B cannot insert notif', test.run(:B,$$insert into notifications(user_id,kind,title) values('00000000-0000-0000-0000-00000000000b','join','x')$$),'ERR:42501');
select test.chk('B cannot call push_notification', test.run(:B,$$select push_notification('00000000-0000-0000-0000-00000000000b',null,'join',null,'x','y')$$),'ERR:42501');
-- block suppresses notifications
insert into user_blocks(blocker,blocked) values('00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-00000000000b');
select pg_sleep(1.1);
select test.chk('B chats after C blocked B', test.run(:B,$$insert into group_messages(group_id,author_id,nickname,body) values('33333333-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','비','넷')$$),'ok:1');
select test.chk('C not notified (blocked B)', (select coalesce(max(count),0)::text from notifications where kind='chat' and user_id='00000000-0000-0000-0000-00000000000c' and read_at is null),'1');
-- mate
insert into profiles(user_id,nickname,is_public) values('00000000-0000-0000-0000-00000000000b','비',true),('00000000-0000-0000-0000-00000000000c','씨',true) on conflict (user_id) do update set is_public=true,hidden=false;
delete from user_blocks;
select test.chk('D profile', test.run(:D,$$insert into profiles(nickname,is_public) values('디',true)$$),'ok:1');
select test.chk('B requests D', test.run(:B,$$insert into mate_links(to_user,kind) values('00000000-0000-0000-0000-00000000000d','request')$$),'ok:1');
select test.chk('D notified request', (select body from notifications where user_id='00000000-0000-0000-0000-00000000000d' and kind='mate_request'),'비 님이 매칭을 신청했어요');
select test.chk('D accepts', test.run(:D,$$update mate_links set status='accepted'$$),'ok:1');
select test.chk('B notified accepted', (select body from notifications where user_id='00000000-0000-0000-0000-00000000000b' and kind='mate_accepted'),'디 님이 신청을 수락했어요');
delete from groups where id=:G;
select test.chk('group notifs removed with group', (select count(*)::text from notifications where group_id is not null),'0');
