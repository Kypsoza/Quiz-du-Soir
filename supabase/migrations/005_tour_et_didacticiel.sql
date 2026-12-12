-- =====================================================================
-- Quiz du Soir — v3 : la Tour des défis + didacticiel lié au compte
--
-- Tour : une tour sans fin, renouvelée chaque mois (saison). Les questions
-- de chaque étage sont les mêmes pour tout le monde. 3 vies par ascension,
-- paliers tous les 10 étages (l'ascension suivante repart du dernier palier),
-- 4 jokers par ascension, un pouvoir à choisir tous les 5 étages.
-- Le classement de la saison = étage le plus haut atteint.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Didacticiel enregistré dans le compte (et plus dans le navigateur)
-- ---------------------------------------------------------------------
alter table public.profiles add column tutorial_done boolean not null default false;

create or replace function public.me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'pseudo', p.pseudo,
                            'is_member', p.is_member, 'is_admin', p.is_admin,
                            'tutorial_done', p.tutorial_done, 'created_at', p.created_at)
  from public.profiles p where p.id = auth.uid()
$$;

create function public.mark_tutorial_done() returns void
language sql security definer set search_path = '' as $$
  update public.profiles set tutorial_done = true where id = auth.uid()
$$;

-- ---------------------------------------------------------------------
-- Questions de la tour : type 'tower' avec un niveau de difficulté 1 à 5
-- ---------------------------------------------------------------------
alter table public.bank_questions drop constraint bank_questions_kind_check;
alter table public.bank_questions add constraint bank_questions_kind_check
  check (kind in ('qcm', 'tf', 'number', 'chrono', 'tower'));
alter table public.bank_questions add column level smallint;
create index bank_tower_level on public.bank_questions (level) where kind = 'tower';

create function public.tower_season() returns text
language sql stable set search_path = '' as $$ select to_char(public.paris_today(), 'YYYY-MM') $$;

-- Étages 1-20 : niveau 1, 21-40 : 2, 41-60 : 3, 61-80 : 4, au-delà : 5
create function public.tower_level(p_floor int) returns int
language sql immutable set search_path = '' as $$ select least(5, 1 + (p_floor - 1) / 20) $$;

create function public.tower_seconds(p_floor int) returns int
language sql immutable set search_path = '' as $$ select case when p_floor > 60 then 15 else 20 end $$;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table public.tower_floors (
  season       text not null,
  floor        int not null,
  question_id  bigint not null references public.bank_questions(id),
  spare_id     bigint not null references public.bank_questions(id),
  primary key (season, floor)
);
create index tower_floors_q on public.tower_floors (question_id);
create index tower_floors_s on public.tower_floors (spare_id);

create table public.tower_runs (
  id             bigint generated always as identity primary key,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  season         text not null,
  start_floor    int not null,
  floor          int not null,
  lives          int not null default 3,
  shield         boolean not null default false,
  extra_seconds  int not null default 0,
  jokers         jsonb not null default '{"fifty":true,"public":true,"swap":true,"time":true}',
  power_offer    jsonb,
  best_floor     int not null default 0,
  errors         int not null default 0,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create index tower_runs_user on public.tower_runs (user_id, season);
create unique index tower_one_active on public.tower_runs (user_id) where finished_at is null;

create table public.tower_answers (
  run_id        bigint not null references public.tower_runs(id) on delete cascade,
  floor         int not null,
  question_id   bigint not null references public.bank_questions(id),
  shown_at      timestamptz not null default now(),
  answered_at   timestamptz,
  choice        smallint,
  is_correct    boolean,
  swapped       boolean not null default false,
  seconds       int not null,
  hidden        smallint[],
  public_stats  jsonb,
  primary key (run_id, floor, question_id)
);
create index tower_answers_q on public.tower_answers (question_id);

create table public.tower_progress (
  user_id     uuid not null references public.profiles(id) on delete cascade,
  season      text not null,
  best_floor  int not null default 0,
  reached_at  timestamptz,
  attempts    int not null default 0,
  primary key (user_id, season)
);

create table public.tower_fill_log (
  level         int primary key,
  requested_at  timestamptz not null
);

alter table public.tower_floors    enable row level security;
alter table public.tower_runs      enable row level security;
alter table public.tower_answers   enable row level security;
alter table public.tower_progress  enable row level security;
alter table public.tower_fill_log  enable row level security;

-- ---------------------------------------------------------------------
-- Construction des étages
-- ---------------------------------------------------------------------
-- Demande à Gemini des questions d'un niveau (au plus une demande toutes les 3 minutes par niveau).
create function public.request_tower_fill(p_level int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.tower_fill_log (level, requested_at) values (p_level, now())
  on conflict (level) do update set requested_at = now()
  where public.tower_fill_log.requested_at < now() - interval '3 minutes';
  if found then
    perform net.http_post(
      url := 'https://xetvslpaacrzajsnoewg.supabase.co/functions/v1/fill-bank',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body := jsonb_build_object('kind', 'tower', 'level', p_level),
      timeout_milliseconds := 150000);
  end if;
end $$;

create function public.tower_stock(p_season text, p_level int) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.bank_questions b
  where b.kind = 'tower' and b.level = p_level
    and not exists (select 1 from public.tower_floors f
                    where f.season = p_season and (f.question_id = b.id or f.spare_id = b.id))
$$;

-- Attribue une question (et une question de secours) à un étage, la même pour tout le monde.
-- Renvoie false si le stock de ce niveau est vide (une génération est alors demandée).
create function public.tower_assign_floor(p_season text, p_floor int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_ids bigint[]; v_lvl int := public.tower_level(p_floor);
begin
  if exists (select 1 from public.tower_floors where season = p_season and floor = p_floor) then return true; end if;
  select array_agg(id) into v_ids from (
    select b.id from public.bank_questions b
    where b.kind = 'tower' and b.level = v_lvl
      and not exists (select 1 from public.tower_floors f
                      where f.season = p_season and (f.question_id = b.id or f.spare_id = b.id))
    order by b.id limit 2) t;
  if coalesce(array_length(v_ids, 1), 0) < 2 then
    perform public.request_tower_fill(v_lvl);
    return false;
  end if;
  insert into public.tower_floors (season, floor, question_id, spare_id)
  values (p_season, p_floor, v_ids[1], v_ids[2]) on conflict do nothing;
  -- Anticipe : prépare le niveau des 10 étages suivants si le stock baisse.
  if public.tower_stock(p_season, public.tower_level(p_floor + 10)) < 16 then
    perform public.request_tower_fill(public.tower_level(p_floor + 10));
  end if;
  return true;
end $$;

-- ---------------------------------------------------------------------
-- État, départ, question, jokers, réponse, pouvoirs
-- ---------------------------------------------------------------------
create function public.tower_state(p_run bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'run_id', r.id, 'season', r.season, 'start_floor', r.start_floor, 'floor', r.floor,
    'lives', r.lives, 'shield', r.shield, 'extra_seconds', r.extra_seconds, 'jokers', r.jokers,
    'power_offer', r.power_offer, 'best_floor', r.best_floor, 'errors', r.errors,
    'finished', r.finished_at is not null)
  from public.tower_runs r where r.id = p_run and r.user_id = auth.uid()
$$;

create function public.tower_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_season text := public.tower_season();
  v_prog public.tower_progress;
  v_run public.tower_runs;
  v_rows jsonb;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  select * into v_prog from public.tower_progress where user_id = auth.uid() and season = v_season;
  select * into v_run from public.tower_runs where user_id = auth.uid() and finished_at is null and season = v_season;
  select jsonb_agg(r order by (r->>'rank')::int) into v_rows from (
    select jsonb_build_object(
      'rank', rank() over (order by tp.best_floor desc, tp.reached_at),
      'pseudo', p.pseudo, 'best_floor', tp.best_floor, 'attempts', tp.attempts,
      'reached_at', tp.reached_at, 'is_me', p.id = auth.uid(),
      'climbing', exists (select 1 from public.tower_runs x where x.user_id = p.id and x.finished_at is null
                          and x.season = v_season)) r
    from public.tower_progress tp join public.profiles p on p.id = tp.user_id
    where tp.season = v_season and p.pseudo is not null and tp.attempts > 0
  ) t;
  return jsonb_build_object(
    'season', v_season,
    'season_end', ((date_trunc('month', public.paris_today()) + interval '1 month')::date + time '00:00') at time zone 'Europe/Paris',
    'best_floor', coalesce(v_prog.best_floor, 0),
    'attempts', coalesce(v_prog.attempts, 0),
    'checkpoint', case when coalesce(v_prog.best_floor, 0) >= 10 then (v_prog.best_floor / 10) * 10 + 1 else 1 end,
    'run', case when v_run.id is null then null else public.tower_state(v_run.id) end,
    'board', coalesce(v_rows, '[]'::jsonb));
end $$;

create function public.tower_start() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_season text := public.tower_season();
  v_best int;
  v_start int;
  v_id bigint;
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  update public.tower_runs set finished_at = now() where user_id = auth.uid() and finished_at is null;
  select best_floor into v_best from public.tower_progress where user_id = auth.uid() and season = v_season;
  v_best := coalesce(v_best, 0);
  v_start := case when v_best >= 10 then (v_best / 10) * 10 + 1 else 1 end;
  insert into public.tower_runs (user_id, season, start_floor, floor, best_floor)
  values (auth.uid(), v_season, v_start, v_start, v_start - 1) returning id into v_id;
  insert into public.tower_progress (user_id, season, attempts) values (auth.uid(), v_season, 1)
  on conflict (user_id, season) do update set attempts = public.tower_progress.attempts + 1;
  return public.tower_state(v_id);
end $$;

create function public.tower_question(p_run bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run public.tower_runs;
  v_fl  public.tower_floors;
  v_ans public.tower_answers;
  v_b   public.bank_questions;
begin
  select * into v_run from public.tower_runs where id = p_run and user_id = auth.uid() for update;
  if not found then raise exception 'Ascension introuvable'; end if;
  if v_run.finished_at is not null then return jsonb_build_object('state', public.tower_state(v_run.id)); end if;
  if v_run.season <> public.tower_season() then
    update public.tower_runs set finished_at = now() where id = v_run.id;
    return jsonb_build_object('season_over', true, 'state', public.tower_state(v_run.id));
  end if;
  if v_run.power_offer is not null then
    return jsonb_build_object('state', public.tower_state(v_run.id));
  end if;

  if not public.tower_assign_floor(v_run.season, v_run.floor) then
    return jsonb_build_object('building', true, 'state', public.tower_state(v_run.id));
  end if;
  select * into v_fl from public.tower_floors where season = v_run.season and floor = v_run.floor;

  select * into v_ans from public.tower_answers
   where run_id = v_run.id and floor = v_run.floor and answered_at is null limit 1;
  if v_ans.run_id is null then
    insert into public.tower_answers (run_id, floor, question_id, seconds)
    values (v_run.id, v_run.floor, v_fl.question_id, public.tower_seconds(v_run.floor) + v_run.extra_seconds)
    returning * into v_ans;
  end if;
  select * into v_b from public.bank_questions where id = v_ans.question_id;

  return jsonb_build_object(
    'state', public.tower_state(v_run.id),
    'floor', v_run.floor, 'level', public.tower_level(v_run.floor),
    'question_id', v_b.id, 'theme', v_b.theme,
    'prompt', v_b.payload->>'prompt', 'choices', v_b.payload->'choices',
    'hidden', to_jsonb(v_ans.hidden), 'public_stats', v_ans.public_stats, 'swapped_from', v_ans.question_id <> v_fl.question_id,
    'seconds', v_ans.seconds,
    'elapsed_ms', floor(extract(epoch from (now() - v_ans.shown_at)) * 1000));
end $$;

create function public.tower_joker(p_run bigint, p_joker text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run public.tower_runs;
  v_ans public.tower_answers;
  v_fl  public.tower_floors;
  v_correct int;
  v_counts int[];
  v_total int;
begin
  select * into v_run from public.tower_runs where id = p_run and user_id = auth.uid() for update;
  if not found or v_run.finished_at is not null then raise exception 'Ascension terminée'; end if;
  if p_joker not in ('fifty', 'public', 'swap', 'time') then raise exception 'Joker inconnu'; end if;
  if coalesce((v_run.jokers->>p_joker)::boolean, false) is not true then raise exception 'Joker déjà utilisé'; end if;
  select * into v_ans from public.tower_answers
   where run_id = v_run.id and floor = v_run.floor and answered_at is null limit 1 for update;
  if v_ans.run_id is null then raise exception 'Aucune question en cours'; end if;
  if extract(epoch from (now() - v_ans.shown_at)) > v_ans.seconds + 1.5 then raise exception 'Temps écoulé'; end if;
  select (answer->>'index')::int into v_correct from public.bank_questions where id = v_ans.question_id;

  if p_joker = 'fifty' then
    update public.tower_answers
       set hidden = (select array_agg(i::smallint) from (select i from generate_series(0, 3) i
                     where i <> v_correct order by random() limit 2) t)
     where run_id = v_ans.run_id and floor = v_ans.floor and question_id = v_ans.question_id;
  elsif p_joker = 'public' then
    select array_agg(coalesce(c, 0) order by i), sum(coalesce(c, 0)) into v_counts, v_total
    from generate_series(0, 3) i
    left join (select ta.choice, count(*)::int c from public.tower_answers ta
               join public.tower_runs r on r.id = ta.run_id
               where r.season = v_run.season and ta.question_id = v_ans.question_id
                 and ta.answered_at is not null and ta.choice is not null and r.user_id <> auth.uid()
               group by ta.choice) s on s.choice = i;
    if coalesce(v_total, 0) = 0 then
      return jsonb_build_object('empty', true, 'message', 'Personne n''est encore passé par ici : ton joker est conservé.');
    end if;
    update public.tower_answers set public_stats = jsonb_build_object('counts', to_jsonb(v_counts), 'total', v_total)
     where run_id = v_ans.run_id and floor = v_ans.floor and question_id = v_ans.question_id;
  elsif p_joker = 'swap' then
    select * into v_fl from public.tower_floors where season = v_run.season and floor = v_run.floor;
    if v_ans.question_id = v_fl.spare_id then raise exception 'Question déjà changée'; end if;
    update public.tower_answers set answered_at = now(), swapped = true
     where run_id = v_ans.run_id and floor = v_ans.floor and question_id = v_ans.question_id;
    insert into public.tower_answers (run_id, floor, question_id, seconds)
    values (v_run.id, v_run.floor, v_fl.spare_id, public.tower_seconds(v_run.floor) + v_run.extra_seconds);
  elsif p_joker = 'time' then
    update public.tower_answers set seconds = seconds * 2
     where run_id = v_ans.run_id and floor = v_ans.floor and question_id = v_ans.question_id;
  end if;

  update public.tower_runs set jokers = jokers || jsonb_build_object(p_joker, false) where id = v_run.id;
  return public.tower_question(v_run.id);
end $$;

create function public.tower_answer(p_run bigint, p_question_id bigint, p_choice int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run     public.tower_runs;
  v_ans     public.tower_answers;
  v_b       public.bank_questions;
  v_el      numeric;
  v_late    boolean;
  v_ok      boolean;
  v_shield  boolean := false;
  v_dead    boolean := false;
  v_floor   int;
  v_prev    int;
  v_record  boolean := false;
  v_offer   jsonb;
  v_cands   text[];
  v_lives   int;
begin
  select * into v_run from public.tower_runs where id = p_run and user_id = auth.uid() for update;
  if not found or v_run.finished_at is not null then raise exception 'Ascension terminée'; end if;
  select * into v_ans from public.tower_answers
   where run_id = v_run.id and floor = v_run.floor and question_id = p_question_id and answered_at is null for update;
  if v_ans.run_id is null then raise exception 'Question déjà répondue'; end if;
  select * into v_b from public.bank_questions where id = p_question_id;

  v_el := extract(epoch from (now() - v_ans.shown_at));
  v_late := v_el > v_ans.seconds + 1.5;
  v_ok := not v_late and p_choice is not null and p_choice = (v_b.answer->>'index')::int;
  update public.tower_answers set answered_at = now(), choice = p_choice, is_correct = v_ok
   where run_id = v_ans.run_id and floor = v_ans.floor and question_id = v_ans.question_id;

  v_floor := v_run.floor;
  if not v_ok then
    if v_run.shield then
      v_shield := true;
      update public.tower_runs set shield = false, errors = errors + 1 where id = v_run.id;
    else
      update public.tower_runs set lives = lives - 1, errors = errors + 1 where id = v_run.id
      returning lives into v_lives;
      v_dead := v_lives <= 0;
    end if;
  end if;

  if v_dead then
    update public.tower_runs set finished_at = now() where id = v_run.id;
  else
    -- Étage franchi
    select best_floor into v_prev from public.tower_progress where user_id = auth.uid() and season = v_run.season;
    v_record := v_floor > coalesce(v_prev, 0);
    update public.tower_progress set best_floor = v_floor, reached_at = now()
     where user_id = auth.uid() and season = v_run.season and best_floor < v_floor;
    -- Pouvoir au choix tous les 5 étages
    if v_floor % 5 = 0 then
      select * into v_run from public.tower_runs where id = v_run.id;
      v_cands := array_remove(array[
        case when v_run.lives < 5 then 'vie' end,
        case when not v_run.shield then 'bouclier' end,
        case when v_run.extra_seconds < 15 then 'temps' end,
        case when (v_run.jokers->>'fifty')::boolean is false then 'joker:fifty' end,
        case when (v_run.jokers->>'public')::boolean is false then 'joker:public' end,
        case when (v_run.jokers->>'swap')::boolean is false then 'joker:swap' end,
        case when (v_run.jokers->>'time')::boolean is false then 'joker:time' end], null);
      select to_jsonb(array_agg(c)) into v_offer from (select c from unnest(v_cands) c order by random() limit 3) t;
    end if;
    update public.tower_runs set floor = v_floor + 1, best_floor = greatest(best_floor, v_floor), power_offer = v_offer
     where id = v_run.id;
  end if;

  return jsonb_build_object(
    'correct', v_ok, 'late', v_late, 'correct_index', (v_b.answer->>'index')::int,
    'explanation', v_b.explanation, 'shield_used', v_shield, 'dead', v_dead,
    'floor', v_floor, 'record', v_record, 'state', public.tower_state(v_run.id));
end $$;

create function public.tower_power(p_run bigint, p_power text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_run public.tower_runs;
begin
  select * into v_run from public.tower_runs where id = p_run and user_id = auth.uid() for update;
  if not found or v_run.finished_at is not null then raise exception 'Ascension terminée'; end if;
  if v_run.power_offer is null or not (v_run.power_offer ? p_power) then raise exception 'Pouvoir indisponible'; end if;
  if p_power = 'vie' then
    update public.tower_runs set lives = least(5, lives + 1) where id = v_run.id;
  elsif p_power = 'bouclier' then
    update public.tower_runs set shield = true where id = v_run.id;
  elsif p_power = 'temps' then
    update public.tower_runs set extra_seconds = extra_seconds + 5 where id = v_run.id;
  elsif p_power like 'joker:%' then
    update public.tower_runs set jokers = jokers || jsonb_build_object(substr(p_power, 7), true) where id = v_run.id;
  end if;
  update public.tower_runs set power_offer = null where id = v_run.id;
  return public.tower_state(v_run.id);
end $$;

create function public.tower_abandon(p_run bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.tower_runs set finished_at = now()
   where id = p_run and user_id = auth.uid() and finished_at is null;
  return public.tower_state(p_run);
end $$;

-- Pour la génération (service_role) : niveaux à alimenter en priorité
create function public.tower_needs() returns jsonb
language sql stable security definer set search_path = '' as $$
  with s as (select public.tower_season() season),
  top as (select coalesce(max(floor), 1) f from public.tower_floors, s where tower_floors.season = s.season)
  select coalesce(jsonb_agg(jsonb_build_object('level', l, 'stock', public.tower_stock(s.season, l)) order by l), '[]'::jsonb)
  from s, top, generate_series(1, least(5, public.tower_level(top.f + 20))) l
$$;

create function public.tower_recent(p_level int, p_limit int default 150) returns setof text
language sql stable security definer set search_path = '' as $$
  select payload->>'prompt' from public.bank_questions where kind = 'tower' and level = p_level
  order by id desc limit p_limit
$$;

-- ingest_bank enregistre aussi le niveau
create or replace function public.ingest_bank(p_items jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_item jsonb; v_n int := 0;
begin
  for v_item in select * from jsonb_array_elements(p_items) loop
    insert into public.bank_questions (kind, theme, payload, answer, explanation, level)
    values (v_item->>'kind', v_item->>'theme', v_item->'payload', v_item->'answer', v_item->>'explanation',
            nullif(v_item->>'level', '')::smallint);
    v_n := v_n + 1;
  end loop;
  return v_n;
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
revoke execute on function public.request_tower_fill(int)                    from authenticated;
revoke execute on function public.tower_assign_floor(text, int)              from authenticated;
revoke execute on function public.tower_stock(text, int)                     from authenticated;
revoke execute on function public.tower_needs()                              from authenticated;
revoke execute on function public.tower_recent(int, int)                     from authenticated;
