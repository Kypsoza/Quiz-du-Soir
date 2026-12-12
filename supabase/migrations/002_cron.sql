-- Génération planifiée du quiz du jour.
-- Les heures sont en UTC : 03h, 12h et 17h UTC, soit au plus tard 18h ou 19h
-- à Paris selon la saison. La fonction ne fait rien si le quiz du jour existe
-- déjà : les passages suivants ne servent qu'à rattraper un échec.
-- Le quiz devient visible à 19h (heure de Paris) grâce à publish_at.
select cron.schedule(
  'quiz-du-soir-generation',
  '0 3,12,17 * * *',
  $$
  select net.http_post(
    url     := 'https://xetvslpaacrzajsnoewg.supabase.co/functions/v1/generate-quiz',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body    := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
