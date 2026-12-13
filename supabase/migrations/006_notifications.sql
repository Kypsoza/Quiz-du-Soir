-- =====================================================================
-- Quiz du Soir — v4 : notifications push
-- =====================================================================
-- Clés de l'application (lisibles uniquement par les fonctions serveur)
create table public.app_secrets (key text primary key, value text not null);
alter table public.app_secrets enable row level security;
-- Les clés VAPID sont créées par la fonction send-push au premier lancement :
-- la clé privée ne quitte jamais le serveur.

create function public.get_app_secret(p_key text) returns text
language sql stable security definer set search_path = '' as $$
  select value from public.app_secrets where key = p_key
$$;

create function public.set_app_secret(p_key text, p_value text) returns void
language sql security definer set search_path = '' as $$
  insert into public.app_secrets (key, value) values (p_key, p_value) on conflict (key) do nothing
$$;

create function public.vapid_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select value from public.app_secrets where key = 'vapid_public'
$$;

-- Abonnements (un par appareil) et préférences (par joueur)
create table public.push_subscriptions (
  endpoint    text primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index push_subs_user on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;

alter table public.profiles add column push_prefs jsonb not null
  default '{"quiz": true, "duel": true, "news": true}';

create table public.notification_log (
  key      text primary key,
  sent_at  timestamptz not null default now(),
  sent     int not null default 0
);
alter table public.notification_log enable row level security;

create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_ua text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member() then raise exception 'Accès réservé aux membres invités'; end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, user_agent)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_ua, 200))
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent;
end $$;

create function public.delete_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid()
$$;

create function public.push_prefs() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('prefs', p.push_prefs,
    'devices', (select count(*) from public.push_subscriptions s where s.user_id = p.id))
  from public.profiles p where p.id = auth.uid()
$$;

create function public.set_push_prefs(p_prefs jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  update public.profiles set push_prefs = jsonb_build_object(
    'quiz', coalesce((p_prefs->>'quiz')::boolean, true),
    'duel', coalesce((p_prefs->>'duel')::boolean, true),
    'news', coalesce((p_prefs->>'news')::boolean, true))
  where id = auth.uid() returning push_prefs
$$;

-- Notification de duel : l'adversaire est prévenu dès la création du défi
create or replace function public.create_duel(p_opponent uuid) returns bigint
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
  perform net.http_post(
    url := 'https://xetvslpaacrzajsnoewg.supabase.co/functions/v1/send-push',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := jsonb_build_object('type', 'duel', 'duel_id', v_id),
    timeout_milliseconds := 60000);
  return v_id;
end $$;

-- Droits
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
revoke execute on function public.get_app_secret(text)                       from authenticated;
revoke execute on function public.set_app_secret(text, text)                 from authenticated;

-- Annonce des quiz : toutes les 5 minutes, la fonction regarde si un quiz vient d'ouvrir
select cron.schedule('notifications-quiz', '*/5 * * * *', $c$
  select net.http_post(url := 'https://xetvslpaacrzajsnoewg.supabase.co/functions/v1/send-push',
    headers := '{"Content-Type": "application/json"}'::jsonb, body := '{"type":"quiz"}'::jsonb,
    timeout_milliseconds := 60000) $c$);
