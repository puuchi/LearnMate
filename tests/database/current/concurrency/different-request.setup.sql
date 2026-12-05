-- 两设备各自发起不同请求、同时评同一题：只允许一条有效评价和一次版本递增。
insert into public.questions(id,space_id,title,answer_markdown) values
('dddddddd-0000-4000-8000-000000000002','cccccccc-0000-4000-8000-000000000001','并发不同请求题','不同请求答案');
insert into public.question_uploads(space_id,role_id,question_id) values
('cccccccc-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','dddddddd-0000-4000-8000-000000000002');
insert into public.learning_progress(space_id,learner_id,question_id,first_learned_on,due_date) values
('cccccccc-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','dddddddd-0000-4000-8000-000000000002','2025-06-02','2025-06-02');