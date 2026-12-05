-- 仅测试：固定两位成员（部署时由管理员/seed 初始化，客户端没有写权限）。
-- 这个文件不包在事务里：后面的测试文件都要看到这两位成员。
\set ON_ERROR_STOP on

insert into public.members (user_id, nickname, color)
values
  ('11111111-1111-4111-8111-111111111111', '小林', '#2f6fed'),
  ('22222222-2222-4222-8222-222222222222', '小周', '#e8590c')
on conflict (user_id) do nothing;

select tests.eq((select count(*)::text from public.members), '2', '成员表只有两位固定成员');
select tests.throws(
  $$insert into public.members (user_id, nickname, color)
    values ('33333333-3333-4333-8333-333333333333', '第三人', '#000000')$$,
  'MEMBERS_FULL',
  '不允许出现第三位成员'
);