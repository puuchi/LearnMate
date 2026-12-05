-- 首版验收主线：8 题个人做 5、留 1 → 搭档看到 4；两人进度互相独立。
\set ON_ERROR_STOP on
\set U1 '11111111-1111-4111-8111-111111111111'
\set U2 '22222222-2222-4222-8222-222222222222'
\set Q8 '00000000-0000-4000-8000-000000000308'
\set Q5 '00000000-0000-4000-8000-000000000305'

begin;
select tests.use_today('2025-06-02');

insert into public.questions (id, title, answer_markdown, source)
select ('00000000-0000-4000-8000-0000000003' || lpad(i::text, 2, '0'))::uuid,
       '题 ' || i, '答案 ' || i, 'yuque'
  from generate_series(1, 8) as i;

set local role authenticated;
select set_config('request.jwt.claim.sub', :'U1', true);

select public.mark_learned(
  (select array_agg(('00000000-0000-4000-8000-0000000003' || lpad(i::text, 2, '0'))::uuid)
     from generate_series(1, 8) as i),
  array[:'U1']::uuid[]);

select tests.eq(tests.today_total(:'U1'), '8', '早上新学 8 题，今日题单 8 道');
select tests.eq(tests.today_count(:'U1', 'personal'), '8', '8 道都待个人复习');
select tests.eq(tests.today_count(:'U1', 'partner'), '8', '8 道都在互测队列');
select tests.eq((select count(*)::text
                   from jsonb_array_elements(public.get_today(:'U1') -> 'items') as x(item)
                  where x.item ->> 'reason' = 'new'), '8', '8 道的 reason 都是 new');

-- ---- 个人复习 5 道：4 道直接过，第 5 道勾「晚上再问我」 ------------------------
do $$
declare
  i integer;
begin
  for i in 1..4 loop
    perform tests.submit(
      '11111111-1111-4111-8111-111111111111',
      ('00000000-0000-4000-8000-0000000003' || lpad(i::text, 2, '0'))::uuid,
      'personal', 'mastered', null, '2025-06-02');
  end loop;
  perform tests.submit(
    '11111111-1111-4111-8111-111111111111',
    '00000000-0000-4000-8000-000000000305', 'personal', 'mastered', true, '2025-06-02');
end
$$;

select tests.eq(tests.today_total(:'U1'), '8', '完成后题单总数仍保留 8');
select tests.eq(tests.today_count(:'U1', 'personal'), '3', '个人还剩 3 道待做');
select tests.eq(tests.today_count(:'U1', 'partner'), '4', '搭档应看到 4 道：3 道没做 + 1 道保留');
select tests.eq((select count(*)::text
                   from jsonb_array_elements(public.get_today(:'U1') -> 'items') as x(item)
                  where (x.item ->> 'completed_today')::boolean), '4', '4 道完全完成');
select tests.eq((select count(*)::text
                   from jsonb_array_elements(public.get_today(:'U1') -> 'items') as x(item)
                  where x.item ->> 'reason' = 'new'), '8', '完成项的来源不因评价而跳变');
select tests.eq(tests.today_field(:'U1', :'Q5', 'partner_requested_on'), '2025-06-02', '保留日期记在进度上');
select tests.eq(tests.today_field(:'U1', :'Q5', 'completed_today'), 'false', '保留题还没完成，等搭档提问');
select tests.eq(tests.today_field(:'U1', :'Q5', 'personal_pending'), 'false', '保留题不再出现在个人队列');

-- ---- 两人进度互相独立 --------------------------------------------------------
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq(tests.today_total(:'U2'), '0', '搭档自己还没学过，题单为空');
select tests.eq(tests.today_total(:'U1'), '8', '搭档也能读到小林的同一份题单');
select tests.eq(tests.today_count(:'U1', 'partner'), '4', '搭档视角同样只剩 4 道可问');

-- 搭档把第 8 题也标记为自己今天学了
select public.mark_learned(array[:'Q8']::uuid[], array[:'U2']::uuid[]);
select tests.eq(tests.today_total(:'U2'), '1', '搭档自己只有 1 道待做');
select tests.eq(tests.today_total(:'U1'), '8', '搭档学习不影响小林的题单');

-- ---- 互测：只能评搭档，且只能评仍在队列里的题 ---------------------------------
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''personal'', ''mastered'', null, ''2025-06-02''::date, %s, gen_random_uuid())',
         :'U1', :'Q8', tests.progress_version(:'U1', :'Q8')),
  'FORBIDDEN', '个人评价只能写本人');

-- 第 1 题小林已经个人通过且没勾保留 → 不在互测队列
select tests.throws(
  format('select public.submit_review(%L::uuid, %L::uuid, ''partner'', ''mastered'', null, ''2025-06-02''::date, %s, gen_random_uuid())',
         :'U1', '00000000-0000-4000-8000-000000000301', tests.progress_version(:'U1', '00000000-0000-4000-8000-000000000301')),
  'NOT_IN_QUEUE', '个人已完成且未保留的题不在互测队列');

-- 把保留的那一道问掉
select tests.submit(:'U1', :'Q5', 'partner', 'mastered', null, '2025-06-02');
select set_config('request.jwt.claim.sub', :'U1', true);
select tests.eq(tests.today_count(:'U1', 'partner'), '3', '保留题问完后搭档只剩 3 道');
select tests.eq(tests.today_field(:'U1', :'Q5', 'completed_today'), 'true', '保留题互测后当天完成');
select tests.eq(tests.today_field(:'U1', :'Q5', 'partner_pending'), 'false', '保留题不再出现在互测队列');

-- 搭档只改了小林那道题的进度，自己的进度不变
select set_config('request.jwt.claim.sub', :'U2', true);
select tests.eq((select count(*)::text from public.learning_progress
                  where learner_id = :'U2'), '1', '互测只写被问者的进度');
select tests.eq(tests.today_count(:'U2', 'personal'), '1', '搭档自己的题仍然待做');

reset role;
rollback;