// =====================================================================
// Quiz du Soir — génération des quiz du jour avec Gemini (matin 9h, soir 19h, défi du dimanche 10h)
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
  "gemini-3.5-flash-lite",
].filter((m, i, a): m is string => !!m && a.indexOf(m) === i);

const THEMES = [
  "Maths du quotidien", "Sciences", "Histoire", "Géographie", "Littérature & Arts",
  "Cinéma & Musique", "Nature & Animaux", "Sport", "Astronomie", "Gastronomie", "Technologies",
  "Langue française", "Mythologie", "Jeux vidéo & pop culture", "Économie & vie pratique",
];
const SLOTS = ["matin", "soir", "defi"];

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

// Quiz normal : 10 questions (2 maths + 8 autres thèmes) et 4 de réserve.
// Grand défi du dimanche : 20 questions (3 maths + 17) et 6 de réserve.
function planThemes(slot: string): { themes: string[]; count: number; maths: number } {
  const count = slot === "defi" ? 20 : 10;
  const maths = slot === "defi" ? 3 : 2;
  const pool = THEMES.filter((t) => t !== "Maths du quotidien");
  let others = shuffle(pool);
  while (others.length < count - maths) others = [...others, ...shuffle(pool)];
  const main = shuffle([...Array(maths).fill("Maths du quotidien"), ...others.slice(0, count - maths)]);
  const spare = ["Maths du quotidien", ...shuffle(THEMES).slice(0, slot === "defi" ? 5 : 3)];
  return { themes: [...main, ...spare], count, maths };
}

// La fonction est coupée par Supabase au bout de 150 s : on se fixe une limite de 125 s (marge pour le plan B)
// et chaque appel à Gemini reçoit un délai maximal. S'il est dépassé, on passe au modèle suivant.
const BUDGET_MS = 125_000;
let startedAt = Date.now();
const remaining = () => BUDGET_MS - (Date.now() - startedAt);

async function callGemini(prompt: string, schema: unknown, temperature: number, maxMs = 75_000): Promise<any> {
  let lastErr = "";
  for (const model of MODELS) {
    const timeout = Math.min(maxMs, remaining() - 5_000);
    if (timeout < 15_000) { lastErr += " / plus assez de temps"; break; }
    let res: Response;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              temperature, responseMimeType: "application/json", responseSchema: schema,
              // Réflexion courte : sans cela, Gemini peut réfléchir plus d'une minute avant d'écrire.
              thinkingConfig: model.startsWith("gemini-2.5") ? { thinkingBudget: 1024 } : { thinkingLevel: "low" },
            },
          }),
          signal: AbortSignal.timeout(timeout),
        },
      );
    } catch (e) {
      lastErr = `${model} : trop lent (${Math.round(timeout / 1000)} s)`;
      console.warn(lastErr, e);
      continue;
    }
    // Modèle absent, quota épuisé ou surchargé : on passe au suivant.
    if ([404, 429, 500, 503].includes(res.status)) { lastErr = `${model} : ${res.status}`; continue; }
    if (!res.ok) throw new Error(`Gemini ${model} : ${res.status} ${await res.text()}`);
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .filter((p: any) => typeof p.text === "string" && !p.thought)
      .map((p: any) => p.text).join("");
    if (!text) { lastErr = `${model} : réponse vide`; continue; }
    try { return JSON.parse(text); } catch { lastErr = `${model} : JSON invalide`; continue; }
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

function generationPrompt(themes: string[], avoid: string[], slot: string): string {
  const level = slot === "defi"
    ? "Niveau DIFFICILE (grand défi du dimanche) : un adulte très cultivé trouve environ 4 questions sur 10. Privilégie les détails précis, les pièges classiques et les connaissances moins courantes, sans tomber dans l'obscur."
    : "Niveau moyen : un adulte cultivé trouve environ 6 questions sur 10. Évite les questions trop faciles (capitales évidentes, planète rouge…) et les détails obscurs.";
  return `Tu écris le "Quiz du Soir", un quiz quotidien de culture générale en français pour des adultes curieux.

Écris exactement ${themes.length} questions à choix multiple, dans cet ordre de thèmes :
${themes.map((t, i) => `${i + 1}. ${t}`).join("\n")}

Règles :
- Une seule bonne réponse, indiscutable et vérifiable, sur des faits stables (pas d'actualité récente, pas de records susceptibles d'avoir changé).
- ${level}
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

// Plan B si Gemini ne répond pas à temps : le quiz est tiré de la banque de questions
// (déjà générées à l'avance), sans reprendre une question d'un quiz récent.
async function bankQuiz(slot: string, recent: string[]): Promise<any[]> {
  const { count, maths: nMaths } = planThemes(slot);
  const { data, error } = await db.from("bank_questions")
    .select("id, theme, payload, answer, explanation").eq("kind", "qcm").limit(1000);
  if (error) throw new Error(error.message);
  const seen = new Set(recent.map((p) => clean(p, 300).toLowerCase()));
  const pool = shuffle((data ?? []).filter((b: any) =>
    Array.isArray(b.payload?.choices) && b.payload.choices.length === 4 &&
    Number.isInteger(b.answer?.index) && !seen.has(clean(b.payload.prompt, 300).toLowerCase())));
  const picked: any[] = pool.filter((b) => b.theme === "Maths du quotidien").slice(0, nMaths);
  const usedThemes = new Map<string, number>();
  for (const b of pool) {
    if (picked.length >= count) break;
    if (picked.includes(b) || b.theme === "Maths du quotidien") continue;
    if ((usedThemes.get(b.theme) ?? 0) >= (slot === "defi" ? 2 : 1)) continue;
    usedThemes.set(b.theme, (usedThemes.get(b.theme) ?? 0) + 1);
    picked.push(b);
  }
  for (const b of pool) { if (picked.length >= count) break; if (!picked.includes(b)) picked.push(b); }
  if (picked.length < count) throw new Error("Banque de questions insuffisante");
  return shuffle(picked).map((b: any) => ({
    theme: THEMES.includes(b.theme) ? b.theme : "Culture générale",
    prompt: clean(b.payload.prompt, 300),
    choices: b.payload.choices.map((c: string) => clean(c, 80)),
    correct_index: b.answer.index,
    explanation: clean(b.explanation, 400),
  }));
}

async function buildQuiz(slot: string): Promise<any[]> {
  const { data: recent } = await db.rpc("recent_prompts", { p_limit: 300 });
  try {
    return await geminiQuiz(slot, recent ?? []);
  } catch (e) {
    console.warn("Gemini indisponible, quiz tiré de la banque :", e);
    return await bankQuiz(slot, recent ?? []);
  }
}

async function geminiQuiz(slot: string, recent: string[]): Promise<any[]> {
  const { themes, count, maths: nMaths } = planThemes(slot);
  const gen = await callGemini(generationPrompt(themes, recent ?? [], slot), GEN_SCHEMA, 1.0, 55_000);

  const items = (gen.questions ?? []).filter((q: any) =>
    q && q.prompt && q.correct && Array.isArray(q.wrong) && q.wrong.length >= 3 &&
    new Set([q.correct, ...q.wrong.slice(0, 3)].map((x: string) => clean(x, 80).toLowerCase())).size === 4
  );

  // Vérification par une seconde passe, seulement s'il reste assez de temps.
  // Les questions validées passent en premier ; s'il en manque, on complète avec les autres.
  let order = items.map((_: any, i: number) => i);
  if (remaining() > 35_000) {
    try {
      const check = await callGemini(checkPrompt(items), CHECK_SCHEMA, 0, remaining() - 10_000);
      const ok = new Set<number>((check.verdicts ?? []).filter((v: any) => v.ok).map((v: any) => v.index));
      const good = order.filter((i) => ok.has(i));
      order = good.length >= count ? good : [...good, ...order.filter((i) => !ok.has(i))];
    } catch (e) {
      console.warn("Vérification impossible, questions conservées :", e);
    }
  }

  const valid = order.map((i) => items[i]);
  // Les premières questions validées, en gardant le bon nombre de maths si possible.
  const picked: any[] = [];
  const maths = valid.filter((q: any) => q.theme === "Maths du quotidien");
  picked.push(...maths.slice(0, nMaths));
  for (const q of valid) {
    if (picked.length >= count) break;
    if (!picked.includes(q)) picked.push(q);
  }
  if (picked.length < count) throw new Error(`Seulement ${picked.length} questions valides, nouvel essai plus tard`);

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
  startedAt = Date.now();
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
  const slot = SLOTS.includes(body.slot) ? body.slot : "soir";
  if (isAdmin) {
    if (typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)) date = body.date;
    force = body.force === true;
    const max = new Date(today); max.setDate(max.getDate() + 7);
    if (new Date(date) > max) return json({ error: "7 jours d'avance maximum" }, 400);
  }

  // Le grand défi n'existe que le dimanche.
  const [y, m, d] = date.split("-").map(Number);
  if (slot === "defi" && new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 0) {
    return json({ status: "skip", reason: "Le grand défi n'a lieu que le dimanche", date, slot });
  }

  const { data: claimed, error: claimErr } = await db.rpc("claim_quiz_generation", {
    p_date: date, p_slot: slot, p_force: force,
  });
  if (claimErr) return json({ error: claimErr.message }, 409);
  if (!claimed) return json({ status: "exists", date, slot });

  try {
    const questions = await buildQuiz(slot);
    const { data: quizId, error } = await db.rpc("ingest_quiz", { p_date: date, p_slot: slot, p_questions: questions });
    if (error) throw new Error(error.message);
    return json({ status: "created", date, slot, quiz_id: quizId });
  } catch (e) {
    await db.rpc("release_quiz_generation", { p_date: date, p_slot: slot });
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
