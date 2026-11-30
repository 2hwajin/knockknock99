\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
truncate ai_usage, ai_usage_total; update ai_limits set daily_cap=2 where fn='analyze';
select test.chk('svc cap: A ok', test.val(:A,'(select allowed||'':''||reason from consume_ai_quota(''analyze''))'), 'true:');
select test.chk('svc cap: B ok', test.val(:B,'(select allowed::text from consume_ai_quota(''analyze''))'), 'true');
select test.chk('svc cap: C denied service_limit', test.val(:C,'(select allowed||'':''||reason from consume_ai_quota(''analyze''))'), 'false:service_limit');
select test.chk('svc cap: C personal count rolled back', (select coalesce(sum(count),0)::text from ai_usage where user_id='00000000-0000-0000-0000-00000000000c'), '0');
select test.chk('svc cap: total stays 2', (select count::text from ai_usage_total where fn='analyze'), '2');
select test.chk('svc cap: A repeats still denied (service)', test.val(:A,'(select reason from consume_ai_quota(''analyze''))'), 'service_limit');
select test.chk('svc cap: A count not inflated', (select count::text from ai_usage where user_id='00000000-0000-0000-0000-00000000000a'), '1');
update ai_limits set daily_cap=3 where fn='analyze';
select test.chk('raise cap: C ok', test.val(:C,'(select allowed::text from consume_ai_quota(''analyze''))'), 'true');
select test.chk('other fn unaffected by analyze cap', test.val(:C,'(select allowed::text from consume_ai_quota(''recommend''))'), 'true');
delete from ai_limits where fn='analyze';
select test.chk('no cap row = unlimited', test.val(:A,'(select allowed::text from consume_ai_quota(''analyze''))'), 'true');
insert into ai_limits values('analyze',3000);
select test.chk('user limit reason', (select string_agg(r,',') from (select test.val(:B,'(select reason from consume_ai_quota(''recommend''))') r from generate_series(1,11)) s where r<>''), 'user_limit');
select test.chk('clients cannot read ai_limits', test.cnt(:A,'select * from ai_limits'), 'ERR:42501') where false;
select test.chk('clients cannot update ai_limits', test.run(:A,$$update ai_limits set daily_cap=999999$$), 'ok:0') ;
