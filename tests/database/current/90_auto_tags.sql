\set S 'cccccccc-0000-4000-8000-000000000001'
\set A 'aaaaaaaa-0000-4000-8000-000000000001'
\set Q 'dddddddd-0900-4000-8000-000000000001'
\set T 'dddddddd-0900-4000-8000-000000000002'
\set TOKEN 'abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd'
begin;
-- Curated positive and adversarial cases: title evidence outweighs incidental answer mentions.
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','RabbitMQ 如何保证消息不丢失？','答案提到了 Redis、数据库、线程池') where name='消息可靠性'),'识别消息可靠性问法');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','RabbitMQ 如何保证消息不丢失？','答案提到了 Redis、数据库、线程池') where name in ('Redis','线程池','数据库索引')),'答案顺带提到的术语不乱贴');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','数组和链表在 Java 中的区别是什么？','') where name='数组'),'数组标签');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','数组和链表在 Java 中的区别是什么？','') where name='链表'),'链表标签');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','操作系统里的进程是如何启动的','') where name='进程管理'),'识别进程启动');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','从操作系统角度讲，一个 Python 脚本是怎么运行起来的？','启动进程之后执行脚本') where name='进程管理'),'脚本执行的操作系统语境');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','消息队列如何处理重复消息？','') where name='消息幂等'),'识别重复消息');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','Redis 缓存击穿怎么解决？','') where name='缓存击穿'),'区分击穿');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','Redis 缓存击穿怎么解决？','') where name in ('缓存穿透','缓存雪崩')),'不混淆三个缓存问题');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','缓存如何保护数据库？','不存在的数据可用布隆过滤器拦截') where name='缓存穿透'),'语境和答案共同判断');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','缓存有什么作用？',E'```java\n布隆过滤器拦截不存在的数据\n```') where name='缓存穿透'),'代码块不提供辅助证据');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','数组索引越界的原因？','') where name='数据库索引'),'数组索引不误判数据库');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','分布式锁的实现？','数据库锁和 synchronized 也有不同用途') where name in ('数据库锁','synchronized')),'区分不同锁语境');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','分布式事务如何实现？','保证原子性，失败时回滚') where name='数据库事务'),'分布式事务不因答案提及回滚就当成数据库事务');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','Spring 的事务为什么失效？','') where name='Spring 事务'),'Spring 事务失效');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','2PC 有哪些问题？','') where name='分布式事务'),'识别英文缩写');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','switch case 如何使用？','') where name='CAS'),'英文词不能被子串误匹配');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','Git 推送和拉取有什么区别？','') where name='消息模型'),'推拉操作不泛化成消息模型');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','讲讲最近做的项目','Redis、MySQL、HashMap、RabbitMQ、Kafka')),'没有充分证据时允许无标签');
insert into public.tags(space_id,name) values(:'S','索引'),(:'S','HTTP/2'),(:'S','C++'),(:'S','基础');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','MySQL 联合索引为什么失效？','') where name='索引'),'优先复用已有别名标签');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','MySQL 联合索引为什么失效？','') where name='数据库索引'),'同一知识点不造重复标签');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','HTTP/2 有什么改进？','') where name='HTTP/2'),'自定义标签字面匹配');
select tests.ok(exists(select 1 from app.suggest_question_tags(:'S','C++ 内存管理','') where name='C++'),'自定义标签正则字符必须转义');
select tests.ok(not exists(select 1 from app.suggest_question_tags(:'S','基础面试题','') where name='基础'),'不自动分配含义不明标签');
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.space_save_question(:'S',:'A',:'Q','RabbitMQ 如何保证消息不丢失？','参考答案',null,null,gen_random_uuid(),'{}') as saved \gset
select tests.ok(:'saved'::jsonb->'tags' ? '消息可靠性','手动新建留空也自动标签');
select tests.ok(exists(select 1 from jsonb_array_elements(:'saved'::jsonb->'tag_details') t where t->>'origin'='auto' and t->>'reason' like '题目匹配%'),'返回来源和匹配理由');
select public.space_save_question(:'S',:'A',:'Q','RabbitMQ 如何保证消息不丢失？','参考答案',null,1,gen_random_uuid(),array['RabbitMQ','重点']) as edited \gset
select tests.ok(not (:'edited'::jsonb->'tags' ? '消息可靠性'),'可以删除自动标签');
select public.space_save_question(:'S',:'A',:'Q','RabbitMQ 如何保证消息不丢失？','补充后的参考答案',null,2,gen_random_uuid(),array['RabbitMQ','重点']) as changed \gset
select tests.ok(not (:'changed'::jsonb->'tags' ? '消息可靠性'),'内容更新不恢复被删除标签');
select tests.ok(:'changed'::jsonb->'tags' ? '重点','手动添加被保留');
select tests.ok(exists(select 1 from jsonb_array_elements(:'changed'::jsonb->'tag_details') t where t->>'name'='RabbitMQ' and t->>'origin'='auto'),'未改动的自动标签不变成人工标签');
select public.space_save_question(:'S',:'A',:'Q','Redis 缓存击穿怎么解决？','新内容',null,3,gen_random_uuid(),array['RabbitMQ','重点']) as renamed \gset
select tests.ok(:'renamed'::jsonb->'tags' ? '缓存击穿','改题后重新计算');
select tests.ok(not (:'renamed'::jsonb->'tags' ? 'RabbitMQ'),'自动标签随内容失效');
select tests.ok(:'renamed'::jsonb->'tags' ? '重点','跨知识点修改仍保留人工标签');
select tests.throws(format('select public.space_save_question(%L,%L,%L,''Redis 缓存击穿怎么解决？'',''旧内容'',null,1,gen_random_uuid(),array[''错误''])',:'S',:'A',:'Q'),'CONFLICT','过期版本不能更改标签');
select public.space_confirm_import(:'S',:'A',gen_random_uuid(),jsonb_build_array(jsonb_build_object('id',:'T','title','HashMap 为什么线程不安全？','answer_markdown','答案','action','create','tags',jsonb_build_array('我的笔记'))),'{}');
select tests.ok(exists(select 1 from jsonb_array_elements(public.space_library(:'S',null)) q where q->>'id'=:'T' and q->'tags' ? 'HashMap' and q->'tags' ? '线程安全' and q->'tags' ? '我的笔记'),'粘贴导入自动和显式标签同时生效');
select public.space_confirm_import(:'S',:'A',gen_random_uuid(),jsonb_build_array(jsonb_build_object('id',:'T','title','HashMap 为什么线程不安全？','answer_markdown','补充后的答案','action','update','expected_version',1,'tags',jsonb_build_array('补充笔记'))),'{}');
select tests.ok(exists(select 1 from jsonb_array_elements(public.space_library(:'S',null)) q where q->>'id'=:'T' and q->'tags' ? '我的笔记' and q->'tags' ? '补充笔记'),'导入更新保留原有人工标签');
select public.space_create_note_connection(:'S',:'A','yuque','标签测试',:'TOKEN',gen_random_uuid());
set local role anon;
select jsonb_build_array(jsonb_build_object('namespace','tags','document_key','note','item_key','q','title','Kafka 如何保证消息有序？','answer_markdown','顺序消费','source_url','https://www.yuque.com/test/book/note','base_revision',null)) as items \gset
select public.note_receive(:'TOKEN',gen_random_uuid(),:'items') as received \gset
select :'received'::jsonb->'items'->0->>'question_id' as note_id \gset
select tests.throws('select app.suggest_question_tags(''cccccccc-0000-4000-8000-000000000001'',''索引'','''')','permission denied','匿名连接不能遍历标签词表');
set local role authenticated;
select tests.ok(exists(select 1 from jsonb_array_elements(public.space_library(:'S',null)) q where q->>'id'=:'note_id' and q->'tags' ? '消息顺序'),'笔记发送自动标签');
select public.space_save_question(:'S',:'A',:'note_id','Kafka 如何保证消息有序？','顺序消费','https://www.yuque.com/test/book/note',1,gen_random_uuid(),array['Kafka','项目经验']);
set local role anon;
select jsonb_set(jsonb_set(:'items'::jsonb,'{0,answer_markdown}','"顺序消费的新说明"'),'{0,base_revision}','1') as changed_note \gset
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'changed_note')->'items'->0->>'status','updated','只改标签不制造笔记内容冲突');
select tests.eq(public.note_receive(:'TOKEN',gen_random_uuid(),:'changed_note')->'items'->0->>'status','unchanged','重复发送不重新分配');
set local role authenticated;
select tests.ok(exists(select 1 from jsonb_array_elements(public.space_library(:'S',null)) q where q->>'id'=:'note_id' and q->'tags' ? '项目经验' and not(q->'tags' ? '消息顺序')),'笔记更新保留人工添加与删除');
reset role;
select tests.eq((select stage::text from public.learning_progress where learner_id=:'A' and question_id=:'note_id'),'1','标签处理不改变学习进度');
select tests.eq((select version::text from public.questions where id=:'note_id'),'3','重复发送不额外增加版本');
select tests.ok((select count(*) from public.question_tags where question_id=:'Q' and origin='auto')<=4,'自动标签不超过四个');
select tests.ok(not exists(select 1 from public.tags where space_id='cccccccc-0000-4000-8000-000000000002'),'不会跨空间创建或复用标签');
insert into public.tags(space_id,name) values(:'S','索引') on conflict do nothing;
select gen_random_uuid() as alias_q \gset
set local role authenticated;
select public.space_save_question(:'S',:'A',:'alias_q','MySQL 联合索引为何失效？','答案',null,null,gen_random_uuid(),'{}');
select public.space_save_question(:'S',:'A',:'alias_q','MySQL 联合索引为何失效？','答案',null,1,gen_random_uuid(),array['MySQL']);
select public.space_save_question(:'S',:'A',:'alias_q','MySQL 联合索引为何失效？','答案更新',null,2,gen_random_uuid(),array['MySQL']) as alias_changed \gset
select tests.ok(not(:'alias_changed'::jsonb->'tags' ? '索引') and not(:'alias_changed'::jsonb->'tags' ? '数据库索引'),'删除别名后标准名称不会绕过排除');
select public.space_save_question(:'S',:'A',:'alias_q','MySQL 联合索引为何失效？','答案更新',null,3,gen_random_uuid(),array['MySQL','索引']) as readded \gset
select tests.ok(:'readded'::jsonb->'tags' ? '索引','手动重新添加取消排除');
rollback;
