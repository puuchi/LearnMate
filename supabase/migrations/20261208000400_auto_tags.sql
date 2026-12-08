-- Deterministic tagging shared by manual entry, paste imports and both note connectors.
-- Rules are versioned with the schema; existing tags remain human-owned during upgrade.
alter table public.question_tags
  add column origin text not null default 'manual' check(origin in ('manual','auto')),
  add column reason text not null default '手动添加',
  add column score integer not null default 100 check(score between 0 and 100),
  add column rule_version integer;

create table public.question_tag_exclusions (
  space_id uuid not null references public.spaces(id),
  question_id uuid not null,
  name_key text not null,
  primary key(question_id,name_key),
  foreign key(space_id,question_id) references public.questions(space_id,id) on delete cascade
);
alter table public.question_tag_exclusions enable row level security;
revoke all on public.question_tag_exclusions from public,anon,authenticated;
grant select on public.question_tag_exclusions to authenticated;
create policy space_read on public.question_tag_exclusions for select to authenticated using(app.can_access(space_id));
grant all on public.question_tag_exclusions to service_role;

create table app.tag_rules (
  key text primary key,
  name text not null unique,
  domain text not null,
  title_pattern text not null,
  aliases text[] not null default '{}',
  context_pattern text,
  answer_pattern text,
  priority integer not null default 50
);
revoke all on app.tag_rules from public,anon,authenticated;
insert into app.tag_rules(key,name,domain,title_pattern,aliases,context_pattern,answer_pattern,priority) values
('array','数组','数据结构与算法','数组|(^|[^a-z0-9_])array([^a-z0-9_]|$)','{}',null,null,60),
('linked-list','链表','数据结构与算法','链表|linkedlist','{}',null,null,60),
('hash-table','哈希表','数据结构与算法','哈希表|散列表|hash.?table','{散列表}',null,null,60),
('tree','树','数据结构与算法','二叉树|平衡树|红黑树|b\+?树','{}',null,null,50),
('complexity','复杂度','数据结构与算法','时间复杂度|空间复杂度|复杂度分析','{}',null,null,70),
('sorting','排序','数据结构与算法','快速排序|归并排序|堆排序|冒泡排序|排序算法','{}',null,null,60),
('binary-search','二分查找','数据结构与算法','二分查找|二分搜索','{二分搜索}',null,null,60),
('dynamic-programming','动态规划','数据结构与算法','动态规划','{}',null,null,60),
('java-collections','集合框架','Java 集合','集合类|集合框架|java.{0,8}集合','{Java集合,Java 集合}',null,null,40),
('arraylist','ArrayList','Java 集合','(^|[^a-z0-9_])arraylist([^a-z0-9_]|$)','{}',null,null,80),
('hashmap','HashMap','Java 集合','(^|[^a-z0-9_])hashmap([^a-z0-9_]|$)','{}',null,null,80),
('concurrenthashmap','ConcurrentHashMap','Java 并发','concurrenthashmap','{}',null,null,80),
('thread-safety','线程安全','并发编程','线程.{0,2}安全','{}',null,null,75),
('thread-pool','线程池','并发编程','线程池|threadpoolexecutor','{}',null,null,80),
('volatile','volatile','Java 并发','(^|[^a-z0-9_])volatile([^a-z0-9_]|$)','{}',null,null,80),
('synchronized','synchronized','Java 并发','(^|[^a-z0-9_])synchronized([^a-z0-9_]|$)','{}',null,null,80),
('threadlocal','ThreadLocal','Java 并发','threadlocal','{}',null,null,80),
('aqs','AQS','Java 并发','(^|[^a-z0-9_])aqs([^a-z0-9_]|$)|抽象队列同步器','{}',null,null,80),
('cas','CAS','并发编程','(^|[^a-z0-9_])cas([^a-z0-9_]|$)|比较并交换','{}',null,null,75),
('deadlock','死锁','操作系统','死锁','{}',null,null,75),
('process-thread','进程与线程','操作系统','进程.{0,8}线程|线程.{0,8}进程','{}',null,null,70),
('virtual-memory','虚拟内存','操作系统','虚拟内存|页面置换|缺页中断','{}',null,null,70),
('io','I/O','操作系统','(^|[^a-z0-9_])([nab]io|io)([^a-z0-9_]|$)|i/o|多路复用|零拷贝','{}',null,null,60),
('jvm','JVM','JVM','(^|[^a-z0-9_])jvm([^a-z0-9_]|$)|java虚拟机','{}',null,null,50),
('jvm-memory','JVM 内存区域','JVM','jvm.{0,8}内存|运行时数据区|堆和栈|方法区|元空间','{JVM内存区域}',null,null,75),
('gc','垃圾回收','JVM','垃圾回收|垃圾收集器|(^|[^a-z0-9_])gc([^a-z0-9_]|$)','{}',null,null,75),
('class-loading','类加载','JVM','类加载|双亲委派','{}',null,null,75),
('mysql','MySQL','数据库','(^|[^a-z0-9_])mysql([^a-z0-9_]|$)|innodb','{}',null,null,65),
('db-index','数据库索引','数据库','索引|最左前缀|回表','{索引}',null,null,75),
('db-transaction','数据库事务','数据库','数据库事务|事务隔离|事务的.{0,4}特性|acid','{事务}','数据库|mysql|innodb|事务','原子性|隔离级别|回滚|持久性',65),
('isolation','隔离级别','数据库','隔离级别|脏读|幻读|不可重复读','{}',null,null,80),
('mvcc','MVCC','数据库','(^|[^a-z0-9_])mvcc([^a-z0-9_]|$)|多版本并发控制','{}',null,null,80),
('db-lock','数据库锁','数据库','数据库.{0,8}锁|mysql.{0,8}锁|innodb.{0,8}锁|行锁|间隙锁|临键锁|next.key.lock','{}',null,null,75),
('sql-optimization','SQL 优化','数据库','慢查询|sql.{0,4}优化|执行计划|explain','{SQL优化}',null,null,75),
('db-log','数据库日志','数据库','redo.?log|undo.?log|binlog|数据库.{0,6}日志','{}',null,null,75),
('redis','Redis','缓存','(^|[^a-z0-9_])redis([^a-z0-9_]|$)','{}',null,null,65),
('cache-consistency','缓存一致性','缓存','缓存.{0,12}一致|缓存.{0,8}数据库|数据库.{0,8}缓存|双写一致','{}',null,null,85),
('cache-penetration','缓存穿透','缓存','缓存穿透','{}','缓存','不存在.{0,12}(key|数据)|布隆过滤器',85),
('cache-breakdown','缓存击穿','缓存','缓存击穿','{}','缓存','热点.{0,8}(key|数据).{0,8}(过期|失效)',85),
('cache-avalanche','缓存雪崩','缓存','缓存雪崩','{}','缓存','大量.{0,8}(key|缓存).{0,8}(过期|失效)|同时过期',85),
('eviction','淘汰策略','缓存','淘汰策略|内存淘汰|(^|[^a-z0-9_])(lru|lfu)([^a-z0-9_]|$)','{}',null,null,75),
('mq','消息队列','消息队列','消息队列|消息中间件','{}',null,null,35),
('rabbitmq','RabbitMQ','消息队列','rabbitmq','{}',null,null,65),
('kafka','Kafka','消息队列','(^|[^a-z0-9_])kafka([^a-z0-9_]|$)','{}',null,null,65),
('mq-model','消息模型','消息队列','消息.{0,8}模型|消息.{0,12}(推|拉)|消息队列.{0,12}模式','{}','消息队列|rabbitmq|kafka','点对点|发布订阅|推模式|拉模式',80),
('mq-reliability','消息可靠性','消息队列','消息.{0,10}(不丢失|丢失|可靠)|可靠投递','{}',null,null,85),
('mq-idempotency','消息幂等','消息队列','重复消费|重复消息|消息.{0,10}幂等|消息.{0,8}重复','{}',null,null,85),
('mq-order','消息顺序','消息队列','消息.{0,10}(有序|顺序)|顺序消费','{}',null,null,85),
('mq-backlog','消息积压','消息队列','消息.{0,5}(积压|堆积)|消费积压','{}',null,null,85),
('mq-retry','消费重试','消息队列','消费.{0,5}重试|消息.{0,5}重试','{}',null,null,85),
('dead-letter','死信队列','消息队列','死信','{}',null,null,85),
('message-routing','消息路由','消息队列','消息.{0,8}路由|无法路由','{}',null,null,85),
('distributed-lock','分布式锁','分布式系统','分布式锁|redlock','{}',null,null,85),
('distributed-transaction','分布式事务','分布式系统','分布式事务|两阶段提交|三阶段提交|(^|[^a-z0-9_])(2pc|3pc|tcc|saga)([^a-z0-9_]|$)','{}',null,null,85),
('cap','CAP','分布式系统','(^|[^a-z0-9_])cap([^a-z0-9_]|$)|cap理论','{}',null,null,80),
('rate-limit','限流','系统设计','限流|令牌桶|漏桶','{}',null,null,75),
('circuit-breaker','熔断与降级','系统设计','熔断|服务降级','{}',null,null,75),
('load-balance','负载均衡','系统设计','负载均衡','{}',null,null,75),
('spring','Spring','Spring','(^|[^a-z0-9_])spring([^a-z0-9_]|$)|springboot','{}',null,null,45),
('ioc','IoC','Spring','(^|[^a-z0-9_])ioc([^a-z0-9_]|$)|依赖注入|控制反转','{}',null,null,80),
('aop','AOP','Spring','(^|[^a-z0-9_])aop([^a-z0-9_]|$)|面向切面','{}',null,null,80),
('spring-transaction','Spring 事务','Spring','spring.{0,8}事务|@transactional|事务.{0,8}失效','{Spring事务}',null,null,85),
('bean-lifecycle','Bean 生命周期','Spring','bean.{0,8}生命周期|循环依赖','{}',null,null,80),
('tcp','TCP','计算机网络','(^|[^a-z0-9_])tcp([^a-z0-9_]|$)|三次握手|四次挥手','{}',null,null,80),
('http','HTTP','计算机网络','(^|[^a-z0-9_])http([^a-z0-9_]|$)|http/[123]|http状态码','{}',null,null,70),
('https','HTTPS','计算机网络','https|(^|[^a-z0-9_])tls([^a-z0-9_]|$)','{}',null,null,80),
('dns','DNS','计算机网络','(^|[^a-z0-9_])dns([^a-z0-9_]|$)|域名解析','{}',null,null,80),
('design-pattern','设计模式','软件设计','设计模式|单例模式|工厂模式|策略模式|观察者模式|代理模式','{}',null,null,70),
('testing','单元测试','工程实践','单元测试|junit|mock测试','{}',null,null,70),
('docker','Docker','工程实践','(^|[^a-z0-9_])docker([^a-z0-9_]|$)','{}',null,null,70),
('xss','XSS','安全','(^|[^a-z0-9_])xss([^a-z0-9_]|$)|跨站脚本','{}',null,null,80),
('csrf','CSRF','安全','(^|[^a-z0-9_])csrf([^a-z0-9_]|$)|跨站请求伪造','{}',null,null,80),
('sql-injection','SQL 注入','安全','sql.{0,2}注入','{SQL注入}',null,null,80);

-- Literal, case-insensitive term match; ASCII boundaries avoid Java/JavaScript and CAS/case.
create function app.tag_term_matches(p_text text,p_term text) returns boolean
language sql immutable set search_path='' as $$
  select exists(select 1 from regexp_matches(lower(p_text),
    '(^|[^a-z0-9_])'||regexp_replace(lower(p_term),'([.\\+*?\[\](){}^$|])','\\\1','g')||'([^a-z0-9_]|$)'))
$$;

create function app.suggest_question_tags(p_space uuid,p_title text,p_answer text)
returns table(name text,score integer,reason text,rule_key text)
language sql stable security definer set search_path='' as $$
 with input as (
   select lower(normalize(coalesce(p_title,''),NFKC)) title,
     lower(left(regexp_replace(coalesce(p_answer,''),'(?s)```.*?```|~~~.*?~~~','','g'),24000)) answer
 ), matched as (
   select r.*,case when i.title ~ r.title_pattern then 100 else 85 end confidence,
     case when i.title ~ r.title_pattern then '题目匹配：'||r.name else '题目语境与答案共同匹配：'||r.name end evidence
   from app.tag_rules r cross join input i
   where (i.title ~ r.title_pattern or (r.context_pattern is not null and i.title ~ r.context_pattern and i.answer ~ r.answer_pattern))
     and not (r.key='db-index' and i.title ~ '数组|下标|索引越界|字符串|列表索引|搜索引擎' and i.title !~ '数据库|mysql|innodb')
     and not (r.key='db-transaction' and i.title ~ '分布式事务|spring|消息事务|事务消息' and i.title !~ '数据库|mysql|innodb')
 ), candidates as (
   select coalesce((select t.name from public.tags t where t.space_id=p_space
       and (app.title_key(t.name)=app.title_key(m.name) or exists(select 1 from unnest(m.aliases) a where app.title_key(a)=app.title_key(t.name)))
       order by (app.title_key(t.name)=app.title_key(m.name)) desc,t.name limit 1),m.name) name,
     m.confidence score,m.evidence reason,m.key rule_key,m.priority
   from matched m
   union all
   select t.name,100,'题目匹配已有标签：'||t.name,null::text,90
   from public.tags t cross join input i
   where t.space_id=p_space and length(t.name)>=2 and length(t.name)<=40
     and app.title_key(t.name) not in ('基础','进阶','高频','重点','面试','其他','待整理','java','数据库','后端','前端')
     and app.tag_term_matches(i.title,t.name)
     and not exists(select 1 from app.tag_rules r where app.title_key(r.name)=app.title_key(t.name)
       or exists(select 1 from unnest(r.aliases) a where app.title_key(a)=app.title_key(t.name)))
 )
 select distinct on (app.title_key(c.name)) c.name,c.score,c.reason,c.rule_key
 from candidates c order by app.title_key(c.name),c.score desc,c.priority desc
$$;

create function app.sync_question_auto_tags(p_space uuid,p_question uuid) returns void
language plpgsql security definer set search_path='' as $$
declare q public.questions; candidate record; tid uuid; keep_ids uuid[]:='{}';
begin
  select * into q from public.questions where id=p_question and space_id=p_space for update;
  if not found then return; end if;
  for candidate in
    select s.* from app.suggest_question_tags(p_space,q.title,q.answer_markdown) s
    where not exists(select 1 from public.question_tag_exclusions e where e.question_id=q.id and
      (e.name_key=app.title_key(s.name) or e.name_key=(select app.title_key(r.name) from app.tag_rules r where r.key=s.rule_key)))
    order by s.score desc,coalesce((select priority from app.tag_rules r where r.key=s.rule_key),90) desc,s.name limit 4
  loop
    insert into public.tags(space_id,name) values(p_space,candidate.name) on conflict do nothing;
    select id into tid from public.tags where space_id=p_space and app.title_key(name)=app.title_key(candidate.name);
    keep_ids:=array_append(keep_ids,tid);
    insert into public.question_tags(space_id,question_id,tag_id,origin,reason,score,rule_version)
      values(p_space,q.id,tid,'auto',candidate.reason,candidate.score,1)
      on conflict(question_id,tag_id) do update set reason=excluded.reason,score=excluded.score,rule_version=excluded.rule_version
      where question_tags.origin='auto' and (question_tags.reason,question_tags.score,question_tags.rule_version) is distinct from (excluded.reason,excluded.score,excluded.rule_version);
  end loop;
  delete from public.question_tags where question_id=q.id and origin='auto' and not(tag_id=any(keep_ids));
  delete from public.tags t where t.space_id=p_space and not exists(select 1 from public.question_tags qt where qt.tag_id=t.id);
end $$;

-- Add explicit tags without treating absent automatic tags as rejected (new/imported questions).
create function app.add_manual_question_tags(p_space uuid,p_question uuid,p_tags text[]) returns void
language plpgsql security definer set search_path='' as $$ declare n text; tid uuid; begin
  if p_tags is null then return; end if;
  if cardinality(p_tags)>30 or exists(select 1 from unnest(p_tags) x where x is null or length(btrim(x)) not between 1 and 60) then raise exception 'INVALID_TAGS'; end if;
  if not exists(select 1 from public.questions where id=p_question and space_id=p_space) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  for n in select distinct btrim(x) from unnest(p_tags) x loop
    insert into public.tags(space_id,name) values(p_space,n) on conflict do nothing;
    select id into tid from public.tags where space_id=p_space and app.title_key(name)=app.title_key(n);
    delete from public.question_tag_exclusions where question_id=p_question and name_key=app.title_key(n);
    delete from public.question_tag_exclusions e using app.tag_rules r where e.question_id=p_question and e.name_key=app.title_key(r.name)
      and (app.title_key(r.name)=app.title_key(n) or exists(select 1 from unnest(r.aliases) a where app.title_key(a)=app.title_key(n)));
    insert into public.question_tags(space_id,question_id,tag_id,origin,reason) values(p_space,p_question,tid,'manual','手动添加')
      on conflict(question_id,tag_id) do update set origin='manual',reason='手动添加',score=100,rule_version=null;
  end loop;
end $$;

create or replace function app.set_question_tags(p_space uuid,p_question uuid,p_tags text[]) returns void
language plpgsql security definer set search_path='' as $$ declare additions text[]; begin
  if p_tags is null then return; end if;
  if cardinality(p_tags)>30 or exists(select 1 from unnest(p_tags) x where x is null or length(btrim(x)) not between 1 and 60) then raise exception 'INVALID_TAGS'; end if;
  if not exists(select 1 from public.questions where id=p_question and space_id=p_space) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  insert into public.question_tag_exclusions(space_id,question_id,name_key)
    select p_space,p_question,app.title_key(t.name) from public.question_tags qt join public.tags t on t.id=qt.tag_id
    where qt.question_id=p_question and not exists(select 1 from unnest(p_tags) n where app.title_key(n)=app.title_key(t.name))
    on conflict do nothing;
  insert into public.question_tag_exclusions(space_id,question_id,name_key)
    select distinct p_space,p_question,app.title_key(r.name) from public.question_tags qt join public.tags t on t.id=qt.tag_id
    join app.tag_rules r on app.title_key(r.name)=app.title_key(t.name) or exists(select 1 from unnest(r.aliases) a where app.title_key(a)=app.title_key(t.name))
    where qt.question_id=p_question and not exists(select 1 from unnest(p_tags) n where app.title_key(n)=app.title_key(t.name))
    on conflict do nothing;
  select coalesce(array_agg(n),'{}') into additions from unnest(p_tags) n
    where not exists(select 1 from public.question_tags qt join public.tags t on t.id=qt.tag_id where qt.question_id=p_question and app.title_key(t.name)=app.title_key(n));
  delete from public.question_tags qt using public.tags t where qt.question_id=p_question and t.id=qt.tag_id
    and not exists(select 1 from unnest(p_tags) n where app.title_key(n)=app.title_key(t.name));
  perform app.add_manual_question_tags(p_space,p_question,additions);
  delete from public.tags t where t.space_id=p_space and not exists(select 1 from public.question_tags qt where qt.tag_id=t.id);
end $$;

create function app.auto_tag_question() returns trigger
language plpgsql security definer set search_path='' as $$ begin
  if current_setting('app.restoring_backup',true)='on' then return new; end if;
  if TG_OP='INSERT' then perform app.sync_question_auto_tags(new.space_id,new.id);
  elsif (new.title,new.answer_markdown) is distinct from (old.title,old.answer_markdown) then perform app.sync_question_auto_tags(new.space_id,new.id);
  end if;
  return new;
end $$;
create trigger question_auto_tags after insert or update of title,answer_markdown on public.questions
  for each row execute function app.auto_tag_question();

-- Metadata supplements existing tags[]; old clients continue working.
create or replace function app.question_json(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select to_jsonb(q)||jsonb_build_object(
   'uploaded_by',coalesce((select jsonb_agg(u.role_id order by u.role_id) from public.question_uploads u where u.question_id=q.id),'[]'::jsonb),
   'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.question_tags qt join public.tags t on t.id=qt.tag_id where qt.question_id=q.id),'[]'::jsonb),
   'tag_details',coalesce((select jsonb_agg(jsonb_build_object('name',t.name,'origin',qt.origin,'reason',qt.reason,'score',qt.score) order by t.name) from public.question_tags qt join public.tags t on t.id=qt.tag_id where qt.question_id=q.id),'[]'::jsonb),
   'learning_states',coalesce((select jsonb_agg(jsonb_build_object('role_id',lp.learner_id,'stage',lp.stage,'reinforcement',lp.reinforcement,'due_date',lp.due_date,'version',lp.version) order by lp.learner_id) from public.learning_progress lp where lp.question_id=q.id),'[]'::jsonb))
 from public.questions q where q.id=p_id;
$$;

revoke all on function app.tag_term_matches(text,text),app.suggest_question_tags(uuid,text,text),app.sync_question_auto_tags(uuid,uuid),
  app.add_manual_question_tags(uuid,uuid,text[]),app.auto_tag_question() from public,anon,authenticated;

-- Existing assignments keep origin=manual; only missing high-confidence tags are added.
do $$ declare q record; begin
  for q in select space_id,id from public.questions order by space_id,id loop
    perform app.sync_question_auto_tags(q.space_id,q.id);
  end loop;
end $$;

-- Apply explicit edits before content changes, so retained auto labels stay automatic.
create or replace function public.space_save_question(p_space uuid,p_uploader uuid,p_id uuid,p_title text,p_answer text,p_source text,
 p_expected_version integer,p_request_id uuid,p_tags text[] default null) returns jsonb
language plpgsql security definer set search_path='' as $$ declare payload jsonb; result jsonb; q public.questions; begin
  perform app.assert_space(p_space,p_uploader);
  if p_uploader is null or p_id is null or p_title is null or btrim(p_title)='' then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','question','uploader',p_uploader,'id',p_id,'title',p_title,'answer',p_answer,'source',p_source,'version',p_expected_version);
  if p_tags is not null then payload:=payload||jsonb_build_object('tags',p_tags); end if;
  result:=app.replay(p_space,p_request_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  select * into q from public.questions where id=p_id for update;
  if found then
    if q.space_id<>p_space then raise exception 'FORBIDDEN' using errcode='42501'; end if;
    if q.version is distinct from p_expected_version then raise exception 'CONFLICT: 题目已修改'; end if;
    if app.title_key(p_title) is distinct from app.title_key(q.title) and exists(select 1 from public.questions other where other.space_id=p_space and other.id<>p_id and app.title_key(other.title)=app.title_key(p_title)) then raise exception 'DUPLICATE: 改名与已有题同名，请在导入预览明确处理'; end if;
    perform app.set_question_tags(p_space,p_id,p_tags);
    update public.questions set title=btrim(p_title),answer_markdown=coalesce(p_answer,''),source=nullif(btrim(p_source),''),version=version+1,updated_at=now() where id=p_id;
    -- 内容修正不是上传，也不是加入学习。
  else
    if p_expected_version is not null then raise exception 'CONFLICT: 题目不存在'; end if;
    if exists(select 1 from public.questions where space_id=p_space and app.title_key(title)=app.title_key(p_title)) then raise exception 'DUPLICATE: 请复用或明确保存为异题'; end if;
    insert into public.questions(space_id,id,title,answer_markdown,source) values(p_space,p_id,btrim(p_title),coalesce(p_answer,''),nullif(btrim(p_source),''));
    insert into public.question_uploads(space_id,role_id,question_id) values(p_space,p_uploader,p_id);
    perform app.mark_roles(p_space,array[p_uploader],array[p_id]);
    perform app.add_manual_question_tags(p_space,p_id,p_tags);
  end if;
  return app.receipt(p_space,p_request_id,payload,app.question_json(p_id));
end $$;

create or replace function public.space_confirm_import(p_space uuid,p_uploader uuid,p_batch_id uuid,p_items jsonb,p_learners uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare payload jsonb; result jsonb; item jsonb; qid uuid; q public.questions; action text; ids uuid[]:='{}'; learned integer; tag_names text[];
begin
  perform app.assert_space(p_space,p_uploader);
  if p_uploader is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 or p_learners is null then raise exception 'INVALID_ARGUMENT'; end if;
  payload:=jsonb_build_object('op','import','uploader',p_uploader,'items',p_items,'learners',p_learners);
  result:=app.replay(p_space,p_batch_id,payload); if result is not null then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended('learning:'||p_space::text,0));
  for item in select value from jsonb_array_elements(p_items) loop
    qid:=(item->>'id')::uuid; action:=item->>'action';
    if qid is null or action is null or action not in ('create','reuse','update') or nullif(btrim(item->>'title'),'') is null then raise exception 'INVALID_ARGUMENT'; end if;
    tag_names:=null;
    if item ? 'tags' and action<>'reuse' then
      if jsonb_typeof(item->'tags')<>'array' or exists(select 1 from jsonb_array_elements(item->'tags') t where jsonb_typeof(t)<>'string') then raise exception 'INVALID_TAGS'; end if;
      select coalesce(array_agg(value),'{}'::text[]) into tag_names from jsonb_array_elements_text(item->'tags');
    end if;
    select * into q from public.questions where id=qid for update;
    if action='create' then
      if found then raise exception 'CONFLICT: 题目 ID 已存在'; end if;
      if exists(select 1 from public.questions where space_id=p_space and app.title_key(title)=app.title_key(item->>'title')) and not coalesce((item->>'allow_duplicate')::boolean,false) then raise exception 'DUPLICATE'; end if;
      insert into public.questions(space_id,id,title,answer_markdown,source) values(p_space,qid,btrim(item->>'title'),coalesce(item->>'answer_markdown',''),nullif(btrim(item->>'source'),''));
    else
      if not found or q.space_id<>p_space then raise exception 'FORBIDDEN' using errcode='42501'; end if;
      if q.version is distinct from (item->>'expected_version')::integer then raise exception 'CONFLICT: 预览后题目已修改'; end if;
      if action='update' then
        if app.title_key(item->>'title') is distinct from app.title_key(q.title) and exists(select 1 from public.questions other where other.space_id=p_space and other.id<>qid and app.title_key(other.title)=app.title_key(item->>'title')) and not coalesce((item->>'allow_duplicate')::boolean,false) then raise exception 'DUPLICATE: 改名与已有题同名，请明确确认异题'; end if;
        perform app.add_manual_question_tags(p_space,qid,tag_names);
        update public.questions set title=btrim(item->>'title'),answer_markdown=coalesce(item->>'answer_markdown',''),source=nullif(btrim(item->>'source'),''),version=version+1,updated_at=now() where id=qid;
      end if;
    end if;
    if action='create' then perform app.add_manual_question_tags(p_space,qid,tag_names); end if;
    insert into public.question_uploads(space_id,role_id,question_id) values(p_space,p_uploader,qid) on conflict do nothing;
    ids:=array_append(ids,qid);
  end loop;
  -- 上传者默认加入，p_learners 仅追加其他学习者；不能通过空数组绕过上传者学习关系。
  learned:=app.mark_roles(p_space,array_append(p_learners,p_uploader),ids);
  return app.receipt(p_space,p_batch_id,payload,jsonb_build_object('count',cardinality(ids),'learned_count',learned));
end $$;
