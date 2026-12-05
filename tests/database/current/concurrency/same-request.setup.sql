-- 两设备并发提交同一请求：只能产生一条评价、一次版本递增。
insert into public.questions(id,space_id,title,answer_markdown) values
('dddddddd-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000001','并发同请求题','同请求答案');
insert into public.question_uploads(space_id,role_id,question_id) values
('cccccccc-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','dddddddd-0000-4000-8000-000000000001');
insert into public.learning_progress(space_id,learner_id,question_id,first_learned_on,due_date) values
('cccccccc-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','dddddddd-0000-4000-8000-000000000001','2025-06-02','2025-06-02');