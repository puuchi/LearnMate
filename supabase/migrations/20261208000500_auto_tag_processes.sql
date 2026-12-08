-- Cover process-start and script-execution notes found during the real-library check.
insert into app.tag_rules(key,name,domain,title_pattern,aliases,context_pattern,answer_pattern,priority) values
('process-management','进程管理','操作系统','进程(?!.*线程)','{进程}','操作系统','创建进程|启动进程|进程启动|fork|execve',75),
('thread-management','线程管理','操作系统','线程(?!池|安全|不安全|同步)','{线程}',null,null,60),
('python','Python','编程语言','(^|[^a-z0-9_])python([^a-z0-9_]|$)','{}',null,null,65);
do $$ declare q record; begin
  for q in select space_id,id from public.questions order by space_id,id loop
    perform app.sync_question_auto_tags(q.space_id,q.id);
  end loop;
end $$;
