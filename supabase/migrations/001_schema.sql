-- =====================================================================
-- Quiz du Soir — schéma Supabase
-- Tables, sécurité (RLS) et fonctions RPC.
-- Les bonnes réponses ne sont jamais lisibles directement par le navigateur :
-- tout passe par des fonctions qui vérifient l'utilisateur et le chrono.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  pseudo      text,
  is_member   boolean not null default false,
  is_admin    boolean not null default false,
  created_at  timestamptz not null default now(),
  constraint pseudo_format check (
    pseudo is null or (char_length(pseudo) between 3 and 20
                       and pseudo ~ '^[A-Za-z0-9À-ÖØ-öø-ÿ_. -]+$')
  )
);
create unique index profiles_pseudo_lower on public.profiles (lower(pseudo));

create table public.invites (
  code        text primary key,
  created_by  uuid references public.profiles(id) on delete set null,
  max_uses    int  not null default 1 check (max_uses between 1 and 100),
  uses        int  not null default 0,
  expires_at  timestamptz,
  created_at  timestamptz not null default now()
);

create table public.quizzes (
  id          bigint generated always as identity primary key,
  quiz_date   date not null unique,
  publish_at  timestamptz not null,
  status      text not null default 'generating' check (status in ('generating','ready')),
  created_at  timestamptz not null default now()
);

create table public.questions (
  id        bigint generated always as identity primary key,
  quiz_id   bigint not null references public.quizzes(id) on delete cascade,
  position  smallint not null,
  theme     text not null,
  prompt    text not null,
  choices   jsonb not null,
  unique (quiz_id, position)
);

create table public.question_keys (
  question_id    bigint primary key references public.questions(id) on delete cascade,
  correct_index  smallint not null check (correct_index between 0 and 3),
  explanation    text not null
);

create table public.attempts (
  id             bigint generated always as identity primary key,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  quiz_id        bigint not null references public.quizzes(id) on delete cascade,
  is_late        boolean not null,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  score          int not null default 0,
  correct_count  int not null default 0,
  unique (user_id, quiz_id)
);
create index attempts_quiz on public.attempts (quiz_id);

create table public.answers (
  attempt_id   bigint not null references public.attempts(id) on delete cascade,
  question_id  bigint not null references public.questions(id) on delete cascade,
  shown_at     timestamptz not null default now(),
  answered_at  timestamptz,
  choice       smallint,
  is_correct   boolean,
  points       int not null default 0,
  primary key (attempt_id, question_id)
);
create index answers_question on public.answers (question_id);

create table public.reports (
  id           bigint generated always as identity primary key,
  question_id  bigint not null references public.questions(id) on delete cascade,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  message      text not null check (char_length(message) between 1 and 500),
  resolved     boolean not null default false,
  created_at   timestamptz not null default now()
);
create index reports_question on public.reports (question_id);
create index reports_user on public.reports (user_id);
create index invites_created_by on public.invites (created_by);

-- ---------------------------------------------------------------------
-- RLS : tout est fermé, l'accès passe par les fonctions ci-dessous.
-- Seule exception : chacun peut lire son propre profil.
-- ---------------------------------------------------------------------
alter table public.profiles      enable row level security;
alter table public.invites       enable row level security;
alter table public.quizzes       enable row level security;
alter table public.questions     enable row level security;
alter table public.question_keys enable row level security;
alter table public.attempts      enable row level security;
alter table public.answers       enable row level security;
alter table public.reports       enable row level security;

create policy "lire son profil" on public.profiles
  for select to authenticated using (id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- Utilitaires
-- ---------------------------------------------------------------------
create function public.paris_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Europe/Paris')::date
$$;

create function public.publish_time(p_date date) returns timestamptz
language sql immutable set search_path = '' as $$
  select (p_date + time '19:00') at time zone 'Europe/Paris'
$$;

create function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select is_member from public.profiles where id = auth.uid()), false)
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- Profil créé à l'inscription. Le tout premier compte devient admin.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_first boolean;
begin
  select not exists (select 1 from public.profiles) into v_first;
  insert into public.profiles (id, is_member, is_admin) values (new.id, v_first, v_first);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------
-- Profil, pseudo, invitations
-- ---------------------------------------------------------------------
create function public.me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'pseudo', p.pseudo,
                            'is_member', p.is_member, 'is_admin', p.is_admin,
                            'created_at', p.created_at)
  from public.profiles p where p.id = auth.uid()
$$;

create function public.set_pseudo(p_pseudo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_pseudo text := btrim(p_pseudo);
begin
  if auth.uid() is null then raise exception 'Non connecté'; end if;
  if v_pseudo is null or char_length(v_pseudo) < 3 or char_length(v_pseudo) > 20 then
    raise exception 'Le pseudo doit faire entre 3 et 20 caractères';
  end if;
  if v_pseudo !~ '^[A-Za-z0-9À-ÖØ-öø-ÿ_. -]+$' then
    raise exception 'Lettres, chiffres, espaces, point, tiret et _ uniquement';
  end if;
  begin
    update public.profiles set pseudo = v_pseudo where id = auth.uid();
  exception when unique_violation then
    raise exception 'Ce pseudo est déjà pris';
  end;
  return public.me();
end $$;

create function public.join_with_invite(p_code text, p_pseudo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_inv public.invites;
begin
  if auth.uid() is null then raise exception 'Non connecté'; end if;
  if not public.is_member() then
    select * into v_inv from public.invites
      where code = upper(btrim(p_code)) for update;
    if not found then raise exception 'Code d''invitation inconnu'; end if;
    if v_inv.uses >= v_inv.max_uses then raise exception 'Ce code a déjà été utilisé'; end if;
    if v_inv.expires_at is not null and v_inv.expires_at < now() then
      raise exception 'Ce code a expiré';
    end if;
    update public.invites set uses = uses + 1 where code = v_inv.code;
    update public.profiles set is_member = true where id = auth.uid();
  end if;
  return public.set_pseudo(p_pseudo);
end $$;

create function public.create_invite(p_max_uses int default 1, p_days int default 14) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_alpha text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code  text;
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  loop
    v_code := '';
    for i in 1..8 loop
      v_code := v_code || substr(v_alpha, 1 + floor(random() * length(v_alpha))::int, 1);
    end loop;
    exit when not exists (select 1 from public.invites where code = v_code);
  end loop;
  insert into public.invites (code, created_by, max_uses, expires_at)
  values (v_code, auth.uid(), greatest(1, least(p_max_uses, 100)),
          case when p_days > 0 then now() + make_interval(days => p_days) end);
  return jsonb_build_object('code', v_code);
end $$;

create function public.list_invites() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'code', code, 'max_uses', max_uses, 'uses', uses,
      'expires_at', expires_at, 'created_at', created_at) order by created_at desc)
    from public.invites), '[]'::jsonb);
end $$;

create function public.delete_invite(p_code text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  delete from public.invites where code = p_code;
end $$;

-- ---------------------------------------------------------------------
-- Liste des quiz (accueil + archives)
-- ---------------------------------------------------------------------
create function public.list_quizzes() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_next timestamptz;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  v_next := public.publish_time(public.paris_today());
  if v_next <= now() then v_next := public.publish_time(public.paris_today() + 1); end if;
  return jsonb_build_object(
    'now', now(),
    'next_publish', v_next,
    'quizzes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'date', q.quiz_date, 'publish_at', q.publish_at,
        'on_time_until', q.publish_at + interval '24 hours',
        'players', (select count(*) from public.attempts x
                    where x.quiz_id = q.id and x.finished_at is not null and not x.is_late),
        'attempt', case when a.id is null then null else jsonb_build_object(
          'score', a.score, 'correct', a.correct_count, 'is_late', a.is_late,
          'finished', a.finished_at is not null) end
      ) order by q.quiz_date desc)
      from public.quizzes q
      left join public.attempts a on a.quiz_id = q.id and a.user_id = auth.uid()
      where q.status = 'ready' and q.publish_at <= now()
    ), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- Jeu : démarrer, question suivante, répondre, correction
-- ---------------------------------------------------------------------
create function public.start_attempt(p_quiz_id bigint) returns jsonb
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
    'attempt_id', v_att.id, 'quiz_id', v_quiz.id, 'date', v_quiz.quiz_date,
    'is_late', v_att.is_late, 'finished', v_att.finished_at is not null,
    'score', v_att.score, 'correct', v_att.correct_count,
    'total', (select count(*) from public.questions where quiz_id = v_quiz.id),
    'answered', (select count(*) from public.answers
                 where attempt_id = v_att.id and answered_at is not null));
end $$;

create function public.next_question(p_attempt_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_att   public.attempts;
  v_q     public.questions;
  v_qid   bigint;
  v_shown timestamptz;
  v_total int;
begin
  select * into v_att from public.attempts where id = p_attempt_id and user_id = auth.uid();
  if not found then raise exception 'Partie introuvable'; end if;
  if v_att.finished_at is not null then return jsonb_build_object('done', true); end if;

  -- Question déjà affichée mais sans réponse : on la renvoie avec son heure
  -- d'affichage d'origine (recharger la page ne remet pas le chrono à zéro).
  select an.question_id, an.shown_at into v_qid, v_shown
  from public.answers an
  where an.attempt_id = v_att.id and an.answered_at is null
  limit 1;

  if v_qid is not null then
    select * into v_q from public.questions where id = v_qid;
  else
    select q.* into v_q from public.questions q
    where q.quiz_id = v_att.quiz_id
      and not exists (select 1 from public.answers an
                      where an.attempt_id = v_att.id and an.question_id = q.id)
    order by q.position limit 1;

    if v_q.id is null then
      update public.attempts set finished_at = coalesce(finished_at, now()) where id = v_att.id;
      return jsonb_build_object('done', true);
    end if;

    insert into public.answers (attempt_id, question_id) values (v_att.id, v_q.id)
    returning shown_at into v_shown;
  end if;

  select count(*) into v_total from public.questions where quiz_id = v_att.quiz_id;
  return jsonb_build_object(
    'done', false, 'question_id', v_q.id, 'position', v_q.position, 'total', v_total,
    'theme', v_q.theme, 'prompt', v_q.prompt, 'choices', v_q.choices,
    'elapsed_ms', floor(extract(epoch from (now() - v_shown)) * 1000),
    'score', v_att.score);
end $$;

create function public.submit_answer(p_attempt_id bigint, p_question_id bigint, p_choice int)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_att     public.attempts;
  v_ans     public.answers;
  v_key     public.question_keys;
  v_elapsed numeric;
  v_correct boolean;
  v_base    int := 0;
  v_bonus   int := 0;
  v_left    int;
  c_limit   constant numeric := 20;   -- secondes du chrono
  c_grace   constant numeric := 1.5;  -- tolérance réseau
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
  v_elapsed := extract(epoch from (now() - v_ans.shown_at));
  v_correct := (p_choice = v_key.correct_index);

  if v_correct then
    v_base := 100;
    if v_elapsed <= c_limit + c_grace then
      v_bonus := round(100 * (1 - greatest(v_elapsed - c_grace, 0) / c_limit));
      v_bonus := greatest(0, least(100, v_bonus));
    end if;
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
    'elapsed', round(v_elapsed, 1), 'score', v_att.score,
    'correct_count', v_att.correct_count, 'finished', v_att.finished_at is not null);
end $$;

create function public.attempt_review(p_quiz_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_att public.attempts;
begin
  select * into v_att from public.attempts where quiz_id = p_quiz_id and user_id = auth.uid();
  if (v_att.id is null or v_att.finished_at is null) and not public.is_admin() then
    raise exception 'Termine le quiz pour voir la correction';
  end if;
  return jsonb_build_object(
    'date', (select quiz_date from public.quizzes where id = p_quiz_id),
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

create function public.report_question(p_question_id bigint, p_message text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  if not exists (select 1 from public.answers an join public.attempts a on a.id = an.attempt_id
                 where an.question_id = p_question_id and a.user_id = auth.uid()
                   and an.answered_at is not null) then
    raise exception 'Tu dois avoir répondu à la question pour la signaler';
  end if;
  insert into public.reports (question_id, user_id, message)
  values (p_question_id, auth.uid(), left(btrim(p_message), 500));
end $$;

-- ---------------------------------------------------------------------
-- Classements
--   day  : quiz du jour, parties à l'heure uniquement (24 h après 19h)
--   week : semaine (lundi → dimanche) du jour donné, parties à l'heure
--   all  : tout, les rattrapages comptent pour 50 %
-- ---------------------------------------------------------------------
create function public.leaderboard(p_period text, p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_date  date;
  v_start date;
  v_rows  jsonb;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;

  if p_period = 'day' then
    v_date := coalesce(p_date, (select max(quiz_date) from public.quizzes
                                 where status = 'ready' and publish_at <= now()));
    select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
      select jsonb_build_object(
        'rank', rank() over (order by a.score desc, (a.finished_at - a.started_at)),
        'pseudo', p.pseudo, 'score', a.score, 'correct', a.correct_count,
        'played', 1, 'is_me', p.id = auth.uid()) r
      from public.attempts a
      join public.quizzes q on q.id = a.quiz_id
      join public.profiles p on p.id = a.user_id
      where q.quiz_date = v_date and not a.is_late and a.finished_at is not null
        and p.pseudo is not null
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

-- ---------------------------------------------------------------------
-- Statistiques du joueur (série, précision par thème…)
-- La série compte les quiz publiés consécutifs joués à l'heure :
-- un jour sans quiz ne casse pas la série.
-- ---------------------------------------------------------------------
create function public.my_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_last_seq bigint;
  v_current int := 0;
  v_best int := 0;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;

  select count(*) into v_last_seq from public.quizzes
   where status = 'ready' and publish_at <= now();

  with seqs as (
    select q.id, row_number() over (order by q.quiz_date) as seq
    from public.quizzes q where q.status = 'ready' and q.publish_at <= now()
  ), played as (
    select s.seq from seqs s
    join public.attempts a on a.quiz_id = s.id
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

-- ---------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------
create function public.admin_quiz(p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_quiz public.quizzes;
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  select * into v_quiz from public.quizzes where quiz_date = p_date;
  if not found then return null; end if;
  return jsonb_build_object(
    'id', v_quiz.id, 'date', v_quiz.quiz_date, 'status', v_quiz.status,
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

create function public.admin_reports() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'message', r.message, 'created_at', r.created_at, 'pseudo', p.pseudo,
      'quiz_date', qz.quiz_date, 'prompt', q.prompt) order by r.created_at desc)
    from public.reports r
    join public.questions q on q.id = r.question_id
    join public.quizzes qz on qz.id = q.quiz_id
    join public.profiles p on p.id = r.user_id
    where not r.resolved), '[]'::jsonb);
end $$;

create function public.admin_resolve_report(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  update public.reports set resolved = true where id = p_id;
end $$;

create function public.admin_update_question(p_question_id bigint, p_prompt text, p_choices jsonb,
                                             p_correct_index int, p_explanation text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  if jsonb_typeof(p_choices) <> 'array' or jsonb_array_length(p_choices) <> 4 then
    raise exception '4 réponses attendues';
  end if;
  update public.questions set prompt = p_prompt, choices = p_choices where id = p_question_id;
  update public.question_keys set correct_index = p_correct_index, explanation = p_explanation
   where question_id = p_question_id;
end $$;

create function public.admin_members() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Réservé à l''admin'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'pseudo', p.pseudo, 'is_admin', p.is_admin, 'created_at', p.created_at,
      'played', (select count(*) from public.attempts a where a.user_id = p.id and a.finished_at is not null))
      order by p.created_at)
    from public.profiles p where p.is_member), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Fonctions internes appelées par la génération (service_role uniquement)
-- ---------------------------------------------------------------------
create function public.claim_quiz_generation(p_date date, p_force boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_quiz public.quizzes;
begin
  select * into v_quiz from public.quizzes where quiz_date = p_date for update;
  if not found then
    insert into public.quizzes (quiz_date, publish_at, status)
    values (p_date, public.publish_time(p_date), 'generating')
    on conflict (quiz_date) do nothing;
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

create function public.release_quiz_generation(p_date date) returns void
language sql security definer set search_path = '' as $$
  delete from public.quizzes where quiz_date = p_date and status = 'generating'
$$;

-- p_questions : [{theme, prompt, choices:[4], correct_index, explanation}, …]
create function public.ingest_quiz(p_date date, p_questions jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_quiz_id bigint;
  v_qid bigint;
  v_item jsonb;
  v_pos int := 0;
begin
  select id into v_quiz_id from public.quizzes where quiz_date = p_date and status = 'generating';
  if v_quiz_id is null then raise exception 'Aucune génération en cours pour %', p_date; end if;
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

create function public.recent_prompts(p_limit int default 300) returns setof text
language sql stable security definer set search_path = '' as $$
  select prompt from public.questions order by id desc limit p_limit
$$;

create function public.check_admin(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select is_admin from public.profiles where id = p_uid), false)
$$;

-- ---------------------------------------------------------------------
-- Droits d'exécution : rien pour les visiteurs anonymes,
-- les fonctions internes réservées au service_role.
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated, service_role;

revoke execute on function public.claim_quiz_generation(date, boolean) from authenticated;
revoke execute on function public.release_quiz_generation(date)        from authenticated;
revoke execute on function public.ingest_quiz(date, jsonb)             from authenticated;
revoke execute on function public.recent_prompts(int)                  from authenticated;
revoke execute on function public.check_admin(uuid)                    from authenticated;
revoke execute on function public.handle_new_user()                    from authenticated;
