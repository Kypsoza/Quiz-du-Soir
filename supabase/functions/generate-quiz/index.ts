// =====================================================================
// Quiz du Soir — génération quotidienne du quiz avec Gemini
//
// Appelée par pg_cron (sans authentification) : génère le quiz du jour
// (date de Paris) s'il n'existe pas encore. Rien d'autre n'est possible
// sans être admin, donc un appel extérieur ne coûte rien de plus.
//
// Appelée par l'admin (jeton de session) : peut choisir la date
// (rattraper des jours passés, préparer les jours suivants) et forcer
// la régénération tant que personne n'a commencé le quiz.
//
// Secrets à définir dans Supabase (Edge Functions → Secrets) :
//   GEMINI_API_KEY   (obligatoire)
//   GEMINI_MODEL     (facultatif, par défaut gemini-3.6-flash)
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const MODELS = [
  Deno.env.get("GEMINI_MODEL"),
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
].filter((m, i, a): m is string => !!m && a.indexOf(m) === i);

const THEMES = [
  "Maths du quotidien", "Sciences", "Histoire", "Géographie", "Littérature & Arts",
  "Cinéma & Musique", "Nature & Animaux", "Sport", "Astronomie", "Gastronomie", "Technologies",
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function parisToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 10 thèmes du jour : 2 maths du quotidien + 8 autres thèmes différents,
// puis 4 questions de réserve au cas où la vérification en rejette.
function planThemes(): string[] {
  const others = shuffle(THEMES.filter((t) => t !== "Maths du quotidien")).slice(0, 8);
  const main = shuffle(["Maths du quotidien", "Maths du quotidien", ...others]);
  const spare = ["Maths du quotidien", ...shuffle(THEMES).slice(0, 3)];
  return [...main, ...spare];
}

async function callGemini(prompt: string, schema: unknown, temperature: number): Promise<any> {
  let lastErr = "";
  for (const model of MODELS) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature,
            responseMimeType: "application/json",
            responseSchema: schema,
          },
        }),
      },
    );
    if (res.status === 404) { lastErr = `${model} introuvable`; continue; }
    if (!res.ok) throw new Error(`Gemini ${model} : ${res.status} ${await res.text()}`);
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .filter((p: any) => typeof p.text === "string" && !p.thought)
      .map((p: any) => p.text).join("");
    if (!text) throw new Error(`Réponse vide de ${model}`);
    return JSON.parse(text);
  }
  throw new Error(`Aucun modèle Gemini disponible (${lastErr})`);
}

const GEN_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          theme: { type: "string" },
          prompt: { type: "string" },
          correct: { type: "string" },
          wrong: { type: "array", items: { type: "string" } },
          explanation: { type: "string" },
        },
        required: ["theme", "prompt", "correct", "wrong", "explanation"],
      },
    },
  },
  required: ["questions"],
};

const CHECK_SCHEMA = {
  type: "object",
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        properties: { index: { type: "integer" }, ok: { type: "boolean" }, reason: { type: "string" } },
        required: ["index", "ok"],
      },
    },
  },
  required: ["verdicts"],
};

function generationPrompt(themes: string[], avoid: string[]): string {
  return `Tu écris le "Quiz du Soir", un quiz quotidien de culture générale en français pour des adultes curieux.

Écris exactement ${themes.length} questions à choix multiple, dans cet ordre de thèmes :
${themes.map((t, i) => `${i + 1}. ${t}`).join("\n")}

Règles :
- Une seule bonne réponse, indiscutable et vérifiable, sur des faits stables (pas d'actualité récente, pas de records susceptibles d'avoir changé).
- Niveau moyen : un adulte cultivé trouve environ 6 questions sur 10. Évite les questions trop faciles et les détails obscurs.
- "Maths du quotidien" : problèmes concrets un peu corsés, à résoudre de tête en moins de 20 secondes (pourcentages successifs, vitesse moyenne, proportionnalité inverse, fractions, conversions, durées, intérêts, échelles). Les mauvaises réponses correspondent aux erreurs classiques (par exemple additionner deux pourcentages).
- Question en une ou deux phrases courtes (moins de 220 caractères).
- "correct" : la bonne réponse, courte (moins de 60 caractères).
- "wrong" : exactement 3 mauvaises réponses plausibles, du même format et de longueur proche que la bonne. Jamais "Toutes les réponses" ni "Aucune".
- "explanation" : 1 ou 2 phrases qui expliquent la réponse et apprennent quelque chose (moins de 280 caractères). Pour les maths, montre le calcul.
- "theme" : recopie exactement le thème demandé.
- Varie les époques, les régions du monde et les sous-sujets.
- N'utilise ni LaTeX ni Markdown : texte brut uniquement (× ÷ − sont autorisés).

Ne réutilise aucune de ces questions récentes :
${avoid.slice(0, 250).map((p) => `- ${p}`).join("\n") || "- (aucune)"}`;
}

function checkPrompt(items: any[]): string {
  return `Tu es un vérificateur de quiz très rigoureux. Pour chaque question ci-dessous, vérifie :
1. que la réponse "correct" est juste (refais les calculs) ;
2. qu'aucune des réponses "wrong" n'est aussi acceptable ;
3. que la question est claire et sans ambiguïté ;
4. que l'explication est exacte.
Réponds ok=false au moindre doute, avec une raison courte.

${JSON.stringify(items.map((q, i) => ({ index: i, theme: q.theme, prompt: q.prompt,
    correct: q.correct, wrong: q.wrong, explanation: q.explanation })))}`;
}

function clean(s: unknown, max: number): string {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

async function buildQuiz(): Promise<any[]> {
  const { data: recent } = await db.rpc("recent_prompts", { p_limit: 300 });
  const themes = planThemes();
  const gen = await callGemini(generationPrompt(themes, recent ?? []), GEN_SCHEMA, 1.0);

  const items = (gen.questions ?? []).filter((q: any) =>
    q && q.prompt && q.correct && Array.isArray(q.wrong) && q.wrong.length >= 3 &&
    new Set([q.correct, ...q.wrong.slice(0, 3)].map((x: string) => clean(x, 80).toLowerCase())).size === 4
  );

  let okIdx = new Set<number>(items.map((_: any, i: number) => i));
  try {
    const check = await callGemini(checkPrompt(items), CHECK_SCHEMA, 0);
    okIdx = new Set((check.verdicts ?? []).filter((v: any) => v.ok).map((v: any) => v.index));
  } catch (e) {
    console.warn("Vérification impossible, questions conservées :", e);
  }

  const valid = items.filter((_: any, i: number) => okIdx.has(i));
  // Les 10 premières questions validées, en gardant au moins 2 maths si possible.
  const picked: any[] = [];
  const maths = valid.filter((q: any) => q.theme === "Maths du quotidien");
  picked.push(...maths.slice(0, 2));
  for (const q of valid) {
    if (picked.length >= 10) break;
    if (!picked.includes(q)) picked.push(q);
  }
  if (picked.length < 10) throw new Error(`Seulement ${picked.length} questions valides, nouvel essai plus tard`);

  return shuffle(picked).map((q: any) => {
    const correct = clean(q.correct, 80);
    const choices = shuffle([correct, ...q.wrong.slice(0, 3).map((w: string) => clean(w, 80))]);
    return {
      theme: THEMES.includes(q.theme) ? q.theme : "Culture générale",
      prompt: clean(q.prompt, 300),
      choices,
      correct_index: choices.indexOf(correct),
      explanation: clean(q.explanation, 400),
    };
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!GEMINI_KEY) return json({ error: "Secret GEMINI_API_KEY manquant" }, 500);

  let body: any = {};
  try { body = await req.json(); } catch { /* corps vide */ }

  // Admin ? (jeton de session de l'utilisateur connecté)
  let isAdmin = false;
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (token.split(".").length === 3) {
    const { data } = await db.auth.getUser(token);
    if (data?.user) {
      const { data: adm } = await db.rpc("check_admin", { p_uid: data.user.id });
      isAdmin = adm === true;
    }
  }

  const today = parisToday();
  let date = today;
  let force = false;
  if (isAdmin) {
    if (typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)) date = body.date;
    force = body.force === true;
    const max = new Date(today); max.setDate(max.getDate() + 7);
    if (new Date(date) > max) return json({ error: "7 jours d'avance maximum" }, 400);
  }

  const { data: claimed, error: claimErr } = await db.rpc("claim_quiz_generation", {
    p_date: date, p_force: force,
  });
  if (claimErr) return json({ error: claimErr.message }, 409);
  if (!claimed) return json({ status: "exists", date });

  try {
    const questions = await buildQuiz();
    const { data: quizId, error } = await db.rpc("ingest_quiz", { p_date: date, p_questions: questions });
    if (error) throw new Error(error.message);
    return json({ status: "created", date, quiz_id: quizId });
  } catch (e) {
    await db.rpc("release_quiz_generation", { p_date: date });
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
