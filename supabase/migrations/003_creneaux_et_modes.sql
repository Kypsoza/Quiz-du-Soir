-- =====================================================================
-- Quiz du Soir — v2 : deux quiz par jour (9h et 19h), grand défi du
-- dimanche (10h), banque de questions et modes de jeu à la demande.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Créneaux des quiz quotidiens
-- ---------------------------------------------------------------------
alter table public.quizzes add column slot text not null default 'soir'
  check (slot in ('matin', 'soir', 'defi'));
alter table public.quizzes drop constraint quizzes_quiz_date_key;
alter table public.quizzes add constraint quizzes_date_slot_key unique (quiz_date, slot);

drop function public.list_quizzes();
drop function public.leaderboard(text, date);
drop function public.my_stats();
drop function public.admin_quiz(date);
drop function public.claim_quiz_generation(date, boolean);
drop function public.release_quiz_generation(date);
drop function public.ingest_quiz(date, jsonb);
drop function public.publish_time(date);

create function public.publish_time(p_date date, p_slot text) returns timestamptz
language sql immutable set search_path = '' as $$
  select (p_date + case p_slot when 'matin' then time '09:00'
                               when 'defi'  then time '10:00'
                               else time '19:00' end) at time zone 'Europe/Paris'
$$;

create function public.list_quizzes() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_next timestamptz; v_next_slot text;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  select t, s into v_next, v_next_slot from (
    select public.publish_time(g::date, s) t, s
    from generate_series(public.paris_today()::timestamp, public.paris_today()::timestamp + interval '7 days', interval '1 day') g
    cross join unnest(array['matin', 'soir', 'defi']) s
    where s <> 'defi' or extract(isodow from g) = 7
  ) c where t > now() order by t limit 1;
  return jsonb_build_object(
    'now', now(), 'today', public.paris_today(),
    'next_publish', v_next, 'next_slot', v_next_slot,
    'quizzes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'date', q.quiz_date, 'slot', q.slot, 'publish_at', q.publish_at,
        'on_time_until', q.publish_at + interval '24 hours',
        'total', (select count(*) from public.questions x where x.quiz_id = q.id),
        'players', (select count(*) from public.attempts x
                    where x.quiz_id = q.id and x.finished_at is not null and not x.is_late),
        'attempt', case when a.id is null then null else jsonb_build_object(
          'score', a.score, 'correct', a.correct_count, 'is_late', a.is_late,
          'finished', a.finished_at is not null) end
      ) order by q.publish_at desc)
      from public.quizzes q
      left join public.attempts a on a.quiz_id = q.id and a.user_id = auth.uid()
      where q.status = 'ready' and q.publish_at <= now()
    ), '[]'::jsonb));
end $$;

-- start_attempt / attempt_review renvoient aussi le créneau
create or replace function public.start_attempt(p_quiz_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_quiz public.quizzes;
  v_att  public.attempts;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  select * into v_quiz from public.quizzes
    where id = p_quiz_id and status = 'ready' and publish_at <= now();
  if not found then raise exception 'Quiz introuvable ou pas encore publié'; end if;

  insert into public.attempts (user_id, quiz_id, is_late)
  values (auth.uid(), v_quiz.id, now() > v_quiz.publish_at + interval '24 hours')
  on conflict (user_id, quiz_id) do nothing;

  select * into v_att from public.attempts where user_id = auth.uid() and quiz_id = v_quiz.id;
  return jsonb_build_object(
    'attempt_id', v_att.id, 'quiz_id', v_quiz.id, 'date', v_quiz.quiz_date, 'slot', v_quiz.slot,
    'is_late', v_att.is_late, 'finished', v_att.finished_at is not null,
    'score', v_att.score, 'correct', v_att.correct_count,
    'total', (select count(*) from public.questions where quiz_id = v_quiz.id),
    'answered', (select count(*) from public.answers
                 where attempt_id = v_att.id and answered_at is not null));
end $$;

create or replace function public.attempt_review(p_quiz_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_att public.attempts;
begin
  select * into v_att from public.attempts where quiz_id = p_quiz_id and user_id = auth.uid();
  if (v_att.id is null or v_att.finished_at is null) and not public.is_admin() then
    raise exception 'Termine le quiz pour voir la correction';
  end if;
  return jsonb_build_object(
    'date', (select quiz_date from public.quizzes where id = p_quiz_id),
    'slot', (select slot from public.quizzes where id = p_quiz_id),
    'score', v_att.score, 'correct', v_att.correct_count, 'is_late', v_att.is_late,
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'position', q.position, 'theme', q.theme, 'prompt', q.prompt,
        'choices', q.choices, 'correct_index', k.correct_index, 'explanation', k.explanation,
        'my_choice', an.choice, 'is_correct', an.is_correct, 'points', an.points
      ) order by q.position)
      from public.questions q
      join public.question_keys k on k.question_id = q.id
      left join public.answers an on an.question_id = q.id and an.attempt_id = v_att.id
      where q.quiz_id = p_quiz_id), '[]'::jsonb));
end $$;

-- Grand défi du dimanche : points doublés
create or replace function public.submit_answer(p_attempt_id bigint, p_question_id bigint, p_choice int)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_att     public.attempts;
  v_ans     public.answers;
  v_key     public.question_keys;
  v_slot    text;
  v_elapsed numeric;
  v_correct boolean;
  v_base    int := 0;
  v_bonus   int := 0;
  v_left    int;
  c_limit   constant numeric := 20;
  c_grace   constant numeric := 1.5;
begin
  select * into v_att from public.attempts
    where id = p_attempt_id and user_id = auth.uid() for update;
  if not found then raise exception 'Partie introuvable'; end if;
  if v_att.finished_at is not null then raise exception 'Partie déjà terminée'; end if;
  if p_choice is null or p_choice < 0 or p_choice > 3 then raise exception 'Choix invalide'; end if;

  select * into v_ans from public.answers
    where attempt_id = v_att.id and question_id = p_question_id for update;
  if not found then raise exception 'Question non affichée'; end if;
  if v_ans.answered_at is not null then raise exception 'Question déjà répondue'; end if;

  select * into v_key from public.question_keys where question_id = p_question_id;
  select slot into v_slot from public.quizzes where id = v_att.quiz_id;
  v_elapsed := extract(epoch from (now() - v_ans.shown_at));
  v_correct := (p_choice = v_key.correct_index);

  if v_correct then
    v_base := 100;
    if v_elapsed <= c_limit + c_grace then
      v_bonus := round(100 * (1 - greatest(v_elapsed - c_grace, 0) / c_limit));
      v_bonus := greatest(0, least(100, v_bonus));
    end if;
    if v_slot = 'defi' then v_base := v_base * 2; v_bonus := v_bonus * 2; end if;
  end if;

  update public.answers
     set answered_at = now(), choice = p_choice, is_correct = v_correct, points = v_base + v_bonus
   where attempt_id = v_att.id and question_id = p_question_id;

  select count(*) into v_left from public.questions q
   where q.quiz_id = v_att.quiz_id
     and not exists (select 1 from public.answers an
                     where an.attempt_id = v_att.id and an.question_id = q.id
                       and an.answered_at is not null);

  update public.attempts
     set score = score + v_base + v_bonus,
         correct_count = correct_count + (case when v_correct then 1 else 0 end),
         finished_at = case when v_left = 0 then now() else null end
   where id = v_att.id
  returning * into v_att;

  return jsonb_build_object(
    'correct', v_correct, 'correct_index', v_key.correct_index,
    'explanation', v_key.explanation, 'base', v_base, 'bonus', v_bonus,
    'elapsed', round(v_elapsed, 1), 'score', v_att.score, 'double', v_slot = 'defi',
    'correct_count', v_att.correct_count, 'finished', v_att.finished_at is not null);
end $$;

-- Classements
--   quiz  : un quiz précis (date + créneau), parties à l'heure
--   day   : matin + soir d'une journée, parties à l'heure
--   week  : lundi → dimanche, tous créneaux, parties à l'heure
--   all   : tout, rattrapages à 50 %
create function public.leaderboard(p_period text, p_date date default null, p_slot text default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_quiz  public.quizzes;
  v_date  date;
  v_start date;
  v_rows  jsonb;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;

  if p_period = 'quiz' then
    select * into v_quiz from public.quizzes
     where status = 'ready' and publish_at <= now()
       and (p_slot is null or slot = p_slot) and (p_date is null or quiz_date = p_date)
     order by publish_at desc limit 1;
    if not found then
      return jsonb_build_object('period', 'quiz', 'slot', p_slot, 'rows', '[]'::jsonb);
    end if;
    select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
      select jsonb_build_object(
        'rank', rank() over (order by a.score desc, (a.finished_at - a.started_at)),
        'pseudo', p.pseudo, 'score', a.score, 'correct', a.correct_count,
        'total', (select count(*) from public.questions x where x.quiz_id = v_quiz.id),
        'played', 1, 'is_me', p.id = auth.uid()) r
      from public.attempts a join public.profiles p on p.id = a.user_id
      where a.quiz_id = v_quiz.id and not a.is_late and a.finished_at is not null and p.pseudo is not null
    ) t;
    return jsonb_build_object('period', 'quiz', 'date', v_quiz.quiz_date, 'slot', v_quiz.slot,
                              'rows', coalesce(v_rows, '[]'::jsonb));

  elsif p_period = 'day' then
    v_date := coalesce(p_date, (select max(quiz_date) from public.quizzes
                                 where status = 'ready' and publish_at <= now() and slot <> 'defi'));
    select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
      select jsonb_build_object(
        'rank', rank() over (order by sum(a.score) desc),
        'pseudo', p.pseudo, 'score', sum(a.score), 'correct', sum(a.correct_count),
        'played', count(*), 'is_me', p.id = auth.uid()) r
      from public.attempts a
      join public.quizzes q on q.id = a.quiz_id
      join public.profiles p on p.id = a.user_id
      where q.quiz_date = v_date and q.slot <> 'defi'
        and not a.is_late and a.finished_at is not null and p.pseudo is not null
      group by p.id, p.pseudo
    ) t;
    return jsonb_build_object('period', 'day', 'date', v_date, 'rows', coalesce(v_rows, '[]'::jsonb));

  elsif p_period = 'week' then
    v_date  := coalesce(p_date, public.paris_today());
    v_start := date_trunc('week', v_date)::date;
    select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
      select jsonb_build_object(
        'rank', rank() over (order by sum(a.score) desc),
        'pseudo', p.pseudo, 'score', sum(a.score), 'correct', sum(a.correct_count),
        'played', count(*), 'is_me', p.id = auth.uid()) r
      from public.attempts a
      join public.quizzes q on q.id = a.quiz_id
      join public.profiles p on p.id = a.user_id
      where q.quiz_date between v_start and v_start + 6
        and not a.is_late and a.finished_at is not null and p.pseudo is not null
      group by p.id, p.pseudo
    ) t;
    return jsonb_build_object('period', 'week', 'start', v_start, 'end', v_start + 6,
                              'rows', coalesce(v_rows, '[]'::jsonb));

  else
    select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
      select jsonb_build_object(
        'rank', rank() over (order by sum(case when a.is_late then a.score / 2 else a.score end) desc),
        'pseudo', p.pseudo,
        'score', sum(case when a.is_late then a.score / 2 else a.score end),
        'correct', sum(a.correct_count), 'played', count(*), 'is_me', p.id = auth.uid()) r
      from public.attempts a
      join public.profiles p on p.id = a.user_id
      where a.finished_at is not null and p.pseudo is not null
      group by p.id, p.pseudo
    ) t;
    return jsonb_build_object('period', 'all', 'rows', coalesce(v_rows, '[]'::jsonb));
  end if;
end $$;

-- Série : jours consécutifs (avec au moins un quiz publié) où le joueur
-- a joué au moins un quiz à l'heure.
create function public.my_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_last_seq bigint;
  v_current int := 0;
  v_best int := 0;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;

  select count(distinct quiz_date) into v_last_seq from public.quizzes
   where status = 'ready' and publish_at <= now();

  with days as (
    select d.quiz_date, row_number() over (order by d.quiz_date) as seq
    from (select distinct quiz_date from public.quizzes
          where status = 'ready' and publish_at <= now()) d
  ), played as (
    select distinct dy.seq from days dy
    join public.quizzes q on q.quiz_date = dy.quiz_date
    join public.attempts a on a.quiz_id = q.id
    where a.user_id = v_uid and not a.is_late and a.finished_at is not null
  ), islands as (
    select seq - row_number() over (order by seq) as grp, seq from played
  ), runs as (
    select count(*)::int as len, max(seq) as last_seq from islands group by grp
  )
  select coalesce(max(len), 0),
         coalesce(max(len) filter (where last_seq >= v_last_seq - 1), 0)
    into v_best, v_current
  from runs;

  return jsonb_build_object(
    'streak', v_current, 'best_streak', v_best,
    'played', (select count(*) from public.attempts where user_id = v_uid and finished_at is not null),
    'perfect', (select count(*) from public.attempts a where a.user_id = v_uid and a.finished_at is not null
                and a.correct_count = (select count(*) from public.questions q where q.quiz_id = a.quiz_id)),
    'total_score', (select coalesce(sum(case when is_late then score / 2 else score end), 0)
                    from public.attempts where user_id = v_uid and finished_at is not null),
    'best_score', (select coalesce(max(score), 0) from public.attempts where user_id = v_uid),
    'answers', (select count(*) from public.answers an join public.attempts a on a.id = an.attempt_id
                where a.user_id = v_uid and an.answered_at is not null),
    'correct', (select count(*) from public.answers an join public.attempts a on a.id = an.attempt_id
                where a.user_id = v_uid and an.is_correct),
    'themes', coalesce((
      select jsonb_agg(jsonb_build_object('theme', theme, 'total', total, 'correct', good) order by theme)
      from (select q.theme, count(*) total, count(*) filter (where an.is_correct) good
            from public.answers an
            join public.attempts a on a.id = an.attempt_id
            join public.questions q on q.id = an.question_id
            where a.user_id = v_uid and an.answered_at is not null
            group by q.theme) t), '[]'::jsonb));
end $$;

create function public.admin_quiz(p_date date, p_slot text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_quiz public.quizzes;
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  select * into v_quiz from public.quizzes where quiz_date = p_date and slot = p_slot;
  if not found then return null; end if;
  return jsonb_build_object(
    'id', v_quiz.id, 'date', v_quiz.quiz_date, 'slot', v_quiz.slot, 'status', v_quiz.status,
    'publish_at', v_quiz.publish_at,
    'players', (select count(*) from public.attempts where quiz_id = v_quiz.id),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'position', q.position, 'theme', q.theme, 'prompt', q.prompt,
        'choices', q.choices, 'correct_index', k.correct_index, 'explanation', k.explanation)
        order by q.position)
      from public.questions q join public.question_keys k on k.question_id = q.id
      where q.quiz_id = v_quiz.id), '[]'::jsonb));
end $$;

create function public.claim_quiz_generation(p_date date, p_slot text, p_force boolean default false)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_quiz public.quizzes;
begin
  select * into v_quiz from public.quizzes where quiz_date = p_date and slot = p_slot for update;
  if not found then
    insert into public.quizzes (quiz_date, slot, publish_at, status)
    values (p_date, p_slot, public.publish_time(p_date, p_slot), 'generating')
    on conflict (quiz_date, slot) do nothing;
    return found;
  end if;
  if v_quiz.status = 'generating' and v_quiz.created_at < now() - interval '10 minutes' then
    update public.quizzes set created_at = now() where id = v_quiz.id;
    return true;
  end if;
  if v_quiz.status = 'ready' and p_force then
    if exists (select 1 from public.attempts where quiz_id = v_quiz.id) then
      raise exception 'Des joueurs ont déjà commencé ce quiz : régénération impossible';
    end if;
    delete from public.questions where quiz_id = v_quiz.id;
    update public.quizzes set status = 'generating', created_at = now() where id = v_quiz.id;
    return true;
  end if;
  return false;
end $$;

create function public.release_quiz_generation(p_date date, p_slot text) returns void
language sql security definer set search_path = '' as $$
  delete from public.quizzes where quiz_date = p_date and slot = p_slot and status = 'generating'
$$;

create function public.ingest_quiz(p_date date, p_slot text, p_questions jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_quiz_id bigint;
  v_qid bigint;
  v_item jsonb;
  v_pos int := 0;
begin
  select id into v_quiz_id from public.quizzes
   where quiz_date = p_date and slot = p_slot and status = 'generating';
  if v_quiz_id is null then raise exception 'Aucune génération en cours pour % %', p_date, p_slot; end if;
  delete from public.questions where quiz_id = v_quiz_id;
  for v_item in select * from jsonb_array_elements(p_questions) loop
    v_pos := v_pos + 1;
    insert into public.questions (quiz_id, position, theme, prompt, choices)
    values (v_quiz_id, v_pos, v_item->>'theme', v_item->>'prompt', v_item->'choices')
    returning id into v_qid;
    insert into public.question_keys (question_id, correct_index, explanation)
    values (v_qid, (v_item->>'correct_index')::smallint, v_item->>'explanation');
  end loop;
  update public.quizzes set status = 'ready' where id = v_quiz_id;
  return v_quiz_id;
end $$;

-- ---------------------------------------------------------------------
-- 2. Banque de questions (modes à la demande)
--   qcm    payload {prompt, choices[4]}       answer {index}
--   tf     payload {statement}                answer {truth}
--   number payload {prompt, unit}             answer {value, tolerance}
--   chrono payload {prompt, items[4]}         answer {order[4], years[4]}
-- ---------------------------------------------------------------------
create table public.bank_questions (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('qcm', 'tf', 'number', 'chrono')),
  theme       text not null,
  payload     jsonb not null,
  answer      jsonb not null,
  explanation text not null,
  created_at  timestamptz not null default now()
);
create index bank_kind_theme on public.bank_questions (kind, theme);
alter table public.bank_questions enable row level security;

create table public.duels (
  id            bigint generated always as identity primary key,
  challenger    uuid not null references public.profiles(id) on delete cascade,
  opponent      uuid not null references public.profiles(id) on delete cascade,
  question_ids  bigint[] not null,
  created_at    timestamptz not null default now(),
  check (challenger <> opponent)
);
create index duels_challenger on public.duels (challenger);
create index duels_opponent on public.duels (opponent);
alter table public.duels enable row level security;

create table public.runs (
  id             bigint generated always as identity primary key,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  mode           text not null check (mode in ('duel', 'survie', 'clm', 'entrainement', 'juste_nombre', 'chrono', 'vf')),
  theme          text,
  duel_id        bigint references public.duels(id) on delete cascade,
  question_ids   bigint[],
  started_at     timestamptz not null default now(),
  ends_at        timestamptz,
  finished_at    timestamptz,
  score          int not null default 0,
  correct_count  int not null default 0,
  answered       int not null default 0
);
create index runs_user_mode on public.runs (user_id, mode);
create index runs_duel on public.runs (duel_id);
create unique index runs_one_per_duel on public.runs (duel_id, user_id) where duel_id is not null;
alter table public.runs enable row level security;

create table public.run_answers (
  run_id       bigint not null references public.runs(id) on delete cascade,
  question_id  bigint not null references public.bank_questions(id) on delete cascade,
  position     int not null,
  shown_at     timestamptz not null default now(),
  answered_at  timestamptz,
  answer       jsonb,
  is_correct   boolean,
  points       int not null default 0,
  primary key (run_id, question_id)
);
create index run_answers_question on public.run_answers (question_id);
alter table public.run_answers enable row level security;

create function public.mode_conf(p_mode text) returns jsonb
language sql immutable set search_path = '' as $$
  select (case p_mode
    when 'duel'         then '{"kind":"qcm","count":10,"seconds":20}'
    when 'entrainement' then '{"kind":"qcm","count":10,"seconds":20}'
    when 'survie'       then '{"kind":"qcm","count":null,"seconds":15,"strict":true}'
    when 'clm'          then '{"kind":"qcm","count":null,"seconds":null,"total":60}'
    when 'juste_nombre' then '{"kind":"number","count":5,"seconds":30}'
    when 'chrono'       then '{"kind":"chrono","count":5,"seconds":40}'
    when 'vf'           then '{"kind":"tf","count":20,"seconds":5,"strict":true}'
  end)::jsonb
$$;

-- Tire des questions de la banque en privilégiant celles que le joueur n'a jamais vues.
create function public.pick_bank(p_kind text, p_theme text, p_user uuid, p_exclude bigint[], p_n int)
returns bigint[]
language sql volatile security definer set search_path = '' as $$
  select coalesce(array_agg(id), '{}') from (
    select b.id from public.bank_questions b
    where b.kind = p_kind and (p_theme is null or b.theme = p_theme)
      and not (b.id = any(coalesce(p_exclude, '{}')))
    order by exists (select 1 from public.run_answers ra join public.runs r on r.id = ra.run_id
                     where r.user_id = p_user and ra.question_id = b.id), random()
    limit p_n) t
$$;

create function public.run_state(p_run bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'run_id', r.id, 'mode', r.mode, 'theme', r.theme, 'duel_id', r.duel_id,
    'conf', public.mode_conf(r.mode), 'total', array_length(r.question_ids, 1),
    'answered', r.answered, 'score', r.score, 'correct', r.correct_count,
    'finished', r.finished_at is not null,
    'ends_in_ms', case when r.ends_at is not null then floor(extract(epoch from (r.ends_at - now())) * 1000) end)
  from public.runs r where r.id = p_run and r.user_id = auth.uid()
$$;

create function public.start_run(p_mode text, p_theme text default null, p_duel_id bigint default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_conf jsonb := public.mode_conf(p_mode);
  v_ids  bigint[];
  v_duel public.duels;
  v_run  public.runs;
  v_n    int;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  if v_conf is null then raise exception 'Mode inconnu'; end if;

  if p_mode = 'duel' then
    select * into v_duel from public.duels where id = p_duel_id and auth.uid() in (challenger, opponent);
    if not found then raise exception 'Duel introuvable'; end if;
    select * into v_run from public.runs where duel_id = v_duel.id and user_id = auth.uid();
    if found then return public.run_state(v_run.id); end if;
    v_ids := v_duel.question_ids;
  else
    update public.runs set finished_at = now()
     where user_id = auth.uid() and mode = p_mode and finished_at is null;
    if p_mode = 'entrainement' and p_theme is null then raise exception 'Choisis un thème'; end if;
    if (v_conf->>'count') is not null then
      v_n := (v_conf->>'count')::int;
      v_ids := public.pick_bank(v_conf->>'kind', case when p_mode = 'entrainement' then p_theme end,
                                auth.uid(), null, v_n);
      if coalesce(array_length(v_ids, 1), 0) < v_n then
        raise exception 'Pas encore assez de questions pour ce mode. Reviens dans un moment.';
      end if;
    elsif (select count(*) from public.bank_questions where kind = v_conf->>'kind') < 30 then
      raise exception 'Pas encore assez de questions pour ce mode. Reviens dans un moment.';
    end if;
  end if;

  insert into public.runs (user_id, mode, theme, duel_id, question_ids, ends_at)
  values (auth.uid(), p_mode, case when p_mode = 'entrainement' then p_theme end,
          case when p_mode = 'duel' then p_duel_id end, v_ids,
          case when v_conf ? 'total' then now() + make_interval(secs => (v_conf->>'total')::int) end)
  returning * into v_run;
  return public.run_state(v_run.id);
end $$;

create function public.next_run_question(p_run bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run   public.runs;
  v_conf  jsonb;
  v_qid   bigint;
  v_pos   int;
  v_shown timestamptz;
  v_b     public.bank_questions;
begin
  select * into v_run from public.runs where id = p_run and user_id = auth.uid() for update;
  if not found then raise exception 'Partie introuvable'; end if;
  if v_run.finished_at is not null then return jsonb_build_object('done', true); end if;
  v_conf := public.mode_conf(v_run.mode);

  if v_run.ends_at is not null and now() > v_run.ends_at + interval '1 second' then
    update public.runs set finished_at = now() where id = v_run.id;
    return jsonb_build_object('done', true);
  end if;

  select question_id, position, shown_at into v_qid, v_pos, v_shown
    from public.run_answers where run_id = v_run.id and answered_at is null limit 1;

  if v_qid is null then
    v_pos := v_run.answered + 1;
    if v_run.question_ids is not null then
      if v_pos > array_length(v_run.question_ids, 1) then
        update public.runs set finished_at = now() where id = v_run.id;
        return jsonb_build_object('done', true);
      end if;
      v_qid := v_run.question_ids[v_pos];
    else
      v_qid := (public.pick_bank(v_conf->>'kind', null, auth.uid(),
                 (select coalesce(array_agg(question_id), '{}') from public.run_answers where run_id = v_run.id), 1))[1];
      if v_qid is null then
        update public.runs set finished_at = now() where id = v_run.id;
        return jsonb_build_object('done', true);
      end if;
    end if;
    insert into public.run_answers (run_id, question_id, position) values (v_run.id, v_qid, v_pos)
    returning shown_at into v_shown;
  end if;

  select * into v_b from public.bank_questions where id = v_qid;
  return jsonb_build_object(
    'done', false, 'question_id', v_qid, 'position', v_pos,
    'total', array_length(v_run.question_ids, 1),
    'kind', v_b.kind, 'theme', v_b.theme, 'payload', v_b.payload,
    'elapsed_ms', floor(extract(epoch from (now() - v_shown)) * 1000),
    'seconds', v_conf->'seconds', 'score', v_run.score, 'correct', v_run.correct_count,
    'ends_in_ms', case when v_run.ends_at is not null
                       then floor(extract(epoch from (v_run.ends_at - now())) * 1000) end);
end $$;

create function public.answer_run(p_run bigint, p_question_id bigint, p_answer jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run     public.runs;
  v_ra      public.run_answers;
  v_b       public.bank_questions;
  v_conf    jsonb;
  v_el      numeric;
  v_sec     numeric;
  v_ok      boolean := false;
  v_base    int := 0;
  v_pts     int := 0;
  v_late    boolean := false;
  v_finish  boolean := false;
  v_err     numeric;
  v_matches int := 0;
begin
  select * into v_run from public.runs where id = p_run and user_id = auth.uid() for update;
  if not found then raise exception 'Partie introuvable'; end if;
  if v_run.finished_at is not null then raise exception 'Partie déjà terminée'; end if;

  select * into v_ra from public.run_answers where run_id = v_run.id and question_id = p_question_id for update;
  if not found then raise exception 'Question non affichée'; end if;
  if v_ra.answered_at is not null then raise exception 'Question déjà répondue'; end if;

  select * into v_b from public.bank_questions where id = p_question_id;
  v_conf := public.mode_conf(v_run.mode);
  v_el := extract(epoch from (now() - v_ra.shown_at));
  v_sec := (v_conf->>'seconds')::numeric;
  if coalesce((v_conf->>'strict')::boolean, false) and v_el > v_sec + 1.5 then v_late := true; end if;
  if v_run.ends_at is not null and now() > v_run.ends_at + interval '1.5 seconds' then
    v_late := true; v_finish := true;
  end if;

  if p_answer is not null and jsonb_typeof(p_answer) = 'object' and not v_late then
    if v_b.kind = 'qcm' then
      v_ok := (p_answer->>'index')::int = (v_b.answer->>'index')::int;
      v_base := case when v_ok then 100 else 0 end;
    elsif v_b.kind = 'tf' then
      v_ok := (p_answer->>'truth')::boolean = (v_b.answer->>'truth')::boolean;
      v_base := case when v_ok then 50 else 0 end;
    elsif v_b.kind = 'number' then
      v_err := abs((p_answer->>'value')::numeric - (v_b.answer->>'value')::numeric);
      v_base := greatest(0, round(100 * (1 - v_err / greatest((v_b.answer->>'tolerance')::numeric, 0.0001))))::int;
      v_ok := v_base >= 50;
    elsif v_b.kind = 'chrono' then
      for i in 0..3 loop
        if (p_answer->'order'->>i)::int = (v_b.answer->'order'->>i)::int then v_matches := v_matches + 1; end if;
      end loop;
      v_base := v_matches * 25;
      v_ok := v_matches = 4;
    end if;
  end if;

  if v_run.mode in ('duel', 'entrainement') then
    v_pts := v_base;
    if v_ok and v_el <= v_sec + 1.5 then
      v_pts := v_pts + greatest(0, least(100, round(100 * (1 - greatest(v_el - 1.5, 0) / v_sec))))::int;
    end if;
  elsif v_run.mode = 'vf' then
    v_pts := v_base;
    if v_ok then v_pts := v_pts + greatest(0, least(50, round(50 * (1 - greatest(v_el - 1, 0) / v_sec))))::int; end if;
  elsif v_run.mode in ('survie', 'clm') then
    v_pts := case when v_ok then 1 else 0 end;
    if v_run.mode = 'survie' and not v_ok then v_finish := true; end if;
  else
    v_pts := v_base;
  end if;

  update public.run_answers set answered_at = now(), answer = p_answer, is_correct = v_ok, points = v_pts
   where run_id = v_run.id and question_id = p_question_id;
  update public.runs
     set score = score + v_pts, correct_count = correct_count + (case when v_ok then 1 else 0 end),
         answered = answered + 1
   where id = v_run.id returning * into v_run;
  if v_run.question_ids is not null and v_run.answered >= array_length(v_run.question_ids, 1) then
    v_finish := true;
  end if;
  if v_finish then update public.runs set finished_at = now() where id = v_run.id; end if;

  return jsonb_build_object(
    'correct', v_ok, 'late', v_late, 'points', v_pts, 'base', v_base, 'matches', v_matches,
    'solution', v_b.answer, 'explanation', v_b.explanation, 'elapsed', round(v_el, 1),
    'score', v_run.score, 'correct_count', v_run.correct_count, 'finished', v_finish);
end $$;

create function public.run_review(p_run bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_run public.runs; v_other jsonb; v_rec int;
begin
  select * into v_run from public.runs where id = p_run and user_id = auth.uid();
  if not found then raise exception 'Partie introuvable'; end if;
  if v_run.finished_at is null then raise exception 'Partie en cours'; end if;
  if v_run.duel_id is not null then
    select jsonb_build_object('pseudo', p.pseudo, 'score', r.score, 'correct', r.correct_count,
                              'finished', r.finished_at is not null)
      into v_other
      from public.duels d
      join public.profiles p on p.id = case when d.challenger = auth.uid() then d.opponent else d.challenger end
      left join public.runs r on r.duel_id = d.id and r.user_id = p.id
     where d.id = v_run.duel_id;
  end if;
  select max(score) into v_rec from public.runs
   where user_id = auth.uid() and mode = v_run.mode and finished_at is not null and id <> v_run.id
     and duel_id is null;
  return jsonb_build_object(
    'run_id', v_run.id, 'mode', v_run.mode, 'theme', v_run.theme, 'score', v_run.score,
    'correct', v_run.correct_count, 'answered', v_run.answered, 'previous_best', v_rec,
    'opponent', v_other,
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'position', ra.position, 'kind', b.kind, 'theme', b.theme, 'payload', b.payload,
        'solution', b.answer, 'explanation', b.explanation, 'answer', ra.answer,
        'is_correct', ra.is_correct, 'points', ra.points) order by ra.position)
      from public.run_answers ra join public.bank_questions b on b.id = ra.question_id
      where ra.run_id = v_run.id and ra.answered_at is not null), '[]'::jsonb));
end $$;

-- Records par mode (meilleure partie de chaque joueur)
create function public.mode_board(p_mode text, p_period text default 'week') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_from timestamptz; v_rows jsonb;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  v_from := case when p_period = 'week'
                 then (date_trunc('week', public.paris_today())::date + time '00:00') at time zone 'Europe/Paris'
                 else '-infinity'::timestamptz end;
  select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
    select jsonb_build_object(
      'rank', rank() over (order by max(x.score) desc),
      'pseudo', p.pseudo, 'score', max(x.score), 'played', count(*), 'is_me', p.id = auth.uid()) r
    from public.runs x join public.profiles p on p.id = x.user_id
    where x.mode = p_mode and x.duel_id is null and x.finished_at is not null
      and x.started_at >= v_from and p.pseudo is not null
    group by p.id, p.pseudo
  ) t;
  return jsonb_build_object('mode', p_mode, 'period', p_period, 'rows', coalesce(v_rows, '[]'::jsonb));
end $$;

create function public.my_modes() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  return jsonb_build_object(
    'records', coalesce((
      select jsonb_object_agg(mode, jsonb_build_object('best', best, 'played', played))
      from (select mode, max(score) best, count(*) played from public.runs
            where user_id = v_uid and finished_at is not null and duel_id is null group by mode) t), '{}'::jsonb),
    'bank', coalesce((
      select jsonb_object_agg(kind, n) from (select kind, count(*) n from public.bank_questions group by kind) t), '{}'::jsonb),
    'bank_themes', coalesce((
      select jsonb_object_agg(theme, n) from (select theme, count(*) n from public.bank_questions
                                              where kind = 'qcm' group by theme) t), '{}'::jsonb),
    'duels', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'created_at', d.created_at, 'mine', d.challenger = v_uid,
        'other', p.pseudo,
        'me', case when mr.id is null then null else jsonb_build_object(
                'score', mr.score, 'correct', mr.correct_count, 'finished', mr.finished_at is not null) end,
        'them', case when orr.id is null or mr.finished_at is null then
                  case when orr.finished_at is not null then jsonb_build_object('finished', true) end
                else jsonb_build_object('score', orr.score, 'correct', orr.correct_count,
                                        'finished', orr.finished_at is not null) end
      ) order by d.created_at desc)
      from public.duels d
      join public.profiles p on p.id = case when d.challenger = v_uid then d.opponent else d.challenger end
      left join public.runs mr on mr.duel_id = d.id and mr.user_id = v_uid
      left join public.runs orr on orr.duel_id = d.id and orr.user_id = p.id
      where v_uid in (d.challenger, d.opponent) and d.created_at > now() - interval '30 days'), '[]'::jsonb));
end $$;

create function public.members_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_member() then coalesce((
    select jsonb_agg(jsonb_build_object('id', id, 'pseudo', pseudo) order by lower(pseudo))
    from public.profiles where is_member and pseudo is not null and id <> auth.uid()), '[]'::jsonb) end
$$;

create function public.create_duel(p_opponent uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_ids bigint[]; v_id bigint;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  if p_opponent = auth.uid() then raise exception 'Tu ne peux pas te défier toi-même'; end if;
  if not exists (select 1 from public.profiles where id = p_opponent and is_member) then
    raise exception 'Joueur introuvable';
  end if;
  v_ids := public.pick_bank('qcm', null, auth.uid(), null, 10);
  if coalesce(array_length(v_ids, 1), 0) < 10 then
    raise exception 'Pas encore assez de questions pour un duel. Reviens dans un moment.';
  end if;
  insert into public.duels (challenger, opponent, question_ids) values (auth.uid(), p_opponent, v_ids)
  returning id into v_id;
  return v_id;
end $$;

-- Fonctions internes de remplissage de la banque (service_role)
create function public.bank_counts() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb)
  from (select kind, count(*) n from public.bank_questions group by kind) t
$$;

create function public.bank_recent(p_kind text, p_limit int default 200) returns setof text
language sql stable security definer set search_path = '' as $$
  select coalesce(payload->>'prompt', payload->>'statement') from public.bank_questions
  where kind = p_kind order by id desc limit p_limit
$$;

create function public.ingest_bank(p_items jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_item jsonb; v_n int := 0;
begin
  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.bank_questions (kind, theme, payload, answer, explanation)
    values (v_item->>'kind', v_item->>'theme', v_item->'payload', v_item->'answer', v_item->>'explanation');
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create function public.admin_bank() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  return public.bank_counts();
end $$;

-- ---------------------------------------------------------------------
-- Droits
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.claim_quiz_generation(date, text, boolean) from authenticated;
revoke execute on function public.release_quiz_generation(date, text)        from authenticated;
revoke execute on function public.ingest_quiz(date, text, jsonb)             from authenticated;
revoke execute on function public.recent_prompts(int)                        from authenticated;
revoke execute on function public.check_admin(uuid)                          from authenticated;
revoke execute on function public.handle_new_user()                          from authenticated;
revoke execute on function public.pick_bank(text, text, uuid, bigint[], int) from authenticated;
revoke execute on function public.bank_counts()                              from authenticated;
revoke execute on function public.bank_recent(text, int)                     from authenticated;
revoke execute on function public.ingest_bank(jsonb)                         from authenticated;
