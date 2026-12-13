// =====================================================================
// Quiz du Soir — remplissage de la banque de questions des modes de jeu
//
// Appelée toutes les heures par pg_cron. À chaque appel, elle choisit le
// type de question le moins fourni par rapport à son objectif, en génère
// un lot avec Gemini, le fait vérifier, puis l'enregistre. Quand toutes
// les réserves sont pleines, elle ne fait rien.
//
//   qcm    → duel, survie, contre-la-montre, entraînement
//   tf     → vrai ou faux éclair
//   number → le juste nombre
//   chrono → chronologie
//   tower  → la Tour des défis (5 niveaux de difficulté, priorité absolue)
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
// Modèles « Lite » : leur quota gratuit est séparé de celui des quiz du jour.
const MODELS = [Deno.env.get("GEMINI_BANK_MODEL"), "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"]
  .filter((m, i, a): m is string => !!m && a.indexOf(m) === i);

const THEMES = [
  "Maths du quotidien", "Sciences", "Histoire", "Géographie", "Littérature & Arts",
  "Cinéma & Musique", "Nature & Animaux", "Sport", "Astronomie", "Gastronomie", "Technologies",
  "Langue française", "Mythologie", "Jeux vidéo & pop culture", "Économie & vie pratique",
];

const TARGET: Record<string, number> = { qcm: 600, tf: 300, number: 150, chrono: 100 };
const BATCH: Record<string, number> = { qcm: 30, tf: 30, number: 15, chrono: 12 };

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const clean = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}

async function gemini(prompt: string, schema: unknown, temperature: number): Promise<any> {
  let last = "";
  for (const model of MODELS) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature, responseMimeType: "application/json", responseSchema: schema },
      }),
    });
    // Modèle absent ou quota épuisé : on passe au suivant.
    if ([404, 429, 503].includes(res.status)) { last = `${model} : ${res.status}`; continue; }
    if (!res.ok) throw new Error(`Gemini ${model} : ${res.status} ${await res.text()}`);
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .filter((p: any) => typeof p.text === "string" && !p.thought).map((p: any) => p.text).join("");
    if (!text) throw new Error(`Réponse vide de ${model}`);
    return JSON.parse(text);
  }
  throw new Error(`Aucun modèle Gemini disponible (${last})`);
}

const arr = (items: unknown) => ({ type: "object", properties: { items: { type: "array", items } }, required: ["items"] });
const QCM_ITEM = { type: "object", properties: {
    theme: { type: "string" }, prompt: { type: "string" }, correct: { type: "string" },
    wrong: { type: "array", items: { type: "string" } }, explanation: { type: "string" } },
    required: ["theme", "prompt", "correct", "wrong", "explanation"] };
const SCHEMAS: Record<string, unknown> = {
  tower: arr(QCM_ITEM),
  qcm: arr({ type: "object", properties: {
    theme: { type: "string" }, prompt: { type: "string" }, correct: { type: "string" },
    wrong: { type: "array", items: { type: "string" } }, explanation: { type: "string" } },
    required: ["theme", "prompt", "correct", "wrong", "explanation"] }),
  tf: arr({ type: "object", properties: {
    theme: { type: "string" }, statement: { type: "string" }, truth: { type: "boolean" }, explanation: { type: "string" } },
    required: ["theme", "statement", "truth", "explanation"] }),
  number: arr({ type: "object", properties: {
    theme: { type: "string" }, prompt: { type: "string" }, value: { type: "number" }, unit: { type: "string" },
    tolerance: { type: "number" }, explanation: { type: "string" } },
    required: ["theme", "prompt", "value", "unit", "tolerance", "explanation"] }),
  chrono: arr({ type: "object", properties: {
    theme: { type: "string" }, prompt: { type: "string" },
    items: { type: "array", items: { type: "object", properties: { label: { type: "string" }, year: { type: "integer" } }, required: ["label", "year"] } },
    explanation: { type: "string" } },
    required: ["theme", "prompt", "items", "explanation"] }),
};

const COMMON = `Règles générales :
- Français impeccable, texte brut (ni Markdown ni LaTeX).
- Faits stables et vérifiables, aucune ambiguïté, pas d'actualité récente ni de records susceptibles d'avoir changé.
- Niveau moyen : un adulte cultivé réussit environ 6 fois sur 10. Pas de questions enfantines.
- "theme" : recopie exactement un des thèmes suivants : ${THEMES.join(", ")}.
- Varie les thèmes, les époques et les régions du monde.
- "explanation" : 1 ou 2 phrases (moins de 260 caractères) qui expliquent la réponse.`;

const LEVELS: Record<number, string> = {
  1: "Niveau 1 sur 5 (premiers étages) : accessible, la plupart des adultes trouvent la réponse (environ 8 sur 10), sans être enfantin.",
  2: "Niveau 2 sur 5 : moyen, un adulte cultivé trouve environ 6 fois sur 10.",
  3: "Niveau 3 sur 5 : difficile, connaissances précises ; un adulte cultivé trouve environ 4 fois sur 10.",
  4: "Niveau 4 sur 5 : très difficile, pour passionnés (environ 2 à 3 sur 10), avec des mauvaises réponses très proches.",
  5: "Niveau 5 sur 5 (sommets de la tour) : expert, détails pointus mais vérifiables et indiscutables ; mauvaises réponses très crédibles.",
};

function towerPrompt(level: number, n: number, avoid: string[]): string {
  const themes = shuffle(THEMES);
  const spread = Array.from({ length: n }, (_, i) => themes[i % themes.length]);
  return `Tu écris les questions de "La Tour des défis", une tour de quiz sans fin : plus on monte, plus c'est dur.

Écris ${n} questions à choix multiple. ${LEVELS[level] ?? LEVELS[5]}
"correct" : la bonne réponse (moins de 60 caractères). "wrong" : exactement 3 mauvaises réponses plausibles, de même format. Jamais "Toutes les réponses" ni "Aucune". Pour les maths du quotidien : calcul faisable de tête en 20 secondes, de plus en plus astucieux avec le niveau.

Répartis les thèmes ainsi : ${spread.join(", ")}.

${COMMON.replace(/- Niveau moyen[^\n]*\n/, "")}

N'écris rien de semblable à ces questions déjà existantes :
${avoid.slice(0, 150).map((p) => `- ${p}`).join("\n") || "- (aucune)"}`;
}

function genPrompt(kind: string, n: number, avoid: string[], theme: string | null = null): string {
  const themes = shuffle(THEMES);
  const spread = theme ? Array(n).fill(theme) : Array.from({ length: n }, (_, i) => themes[i % themes.length]);
  const intro: Record<string, string> = {
    qcm: `Écris ${n} questions à choix multiple. "correct" : la bonne réponse (moins de 60 caractères). "wrong" : exactement 3 mauvaises réponses plausibles, de même format. Jamais "Toutes les réponses" ni "Aucune". Pour les maths du quotidien : problèmes concrets à résoudre de tête en 15 secondes.`,
    tf: `Écris ${n} affirmations pour un jeu de vrai ou faux éclair (5 secondes pour répondre). "statement" : une affirmation courte et nette (moins de 140 caractères), lisible d'un coup d'œil. Environ la moitié vraies, la moitié fausses ; les fausses doivent être crédibles (idées reçues, dates ou chiffres légèrement faux). "truth" : true si l'affirmation est vraie.`,
    number: `Écris ${n} questions dont la réponse est un nombre, pour le jeu "Le juste nombre" : année d'un événement, distance, hauteur, population, durée, quantité… "value" : la valeur exacte de référence (un nombre). "unit" : l'unité affichée à côté de la saisie ("année", "km", "m", "habitants", "jours"…). "tolerance" : l'écart au-delà duquel la réponse ne rapporte plus aucun point (environ 15 à 40 % de la valeur pour une grandeur, 20 à 80 ans pour une date selon l'époque). La valeur doit être connue avec précision et ne pas varier selon les sources.`,
    chrono: `Écris ${n} manches pour le jeu "Chronologie". Chaque manche : une consigne courte ("prompt", par exemple "Du plus ancien au plus récent") et exactement 4 éléments ("items") à remettre dans l'ordre : événements, inventions, œuvres, naissances de personnages… Chaque élément a un libellé court ("label", moins de 50 caractères, sans la date) et son année ("year", entier, négatif pour av. J.-C.). Les 4 années doivent être toutes différentes et assez espacées pour être départagées. Les 4 éléments d'une manche partagent un même sujet.`,
  };
  return `Tu écris des questions pour le "Quiz du Soir", un jeu de culture générale entre amis.

${intro[kind]}

Répartis les thèmes ainsi : ${spread.join(", ")}.

${COMMON}

N'écris rien de semblable à ces questions déjà existantes :
${avoid.slice(0, 200).map((p) => `- ${p}`).join("\n") || "- (aucune)"}`;
}

const CHECK = { type: "object", properties: { verdicts: { type: "array", items: { type: "object",
  properties: { index: { type: "integer" }, ok: { type: "boolean" } }, required: ["index", "ok"] } } }, required: ["verdicts"] };

async function verify(kind: string, items: any[]): Promise<Set<number>> {
  try {
    const res = await gemini(`Tu es un vérificateur de quiz très rigoureux. Pour chaque élément ci-dessous (type "${kind}"), vérifie que la réponse indiquée est exacte (refais les calculs, vérifie les dates et les chiffres), qu'il n'y a pas d'ambiguïté et que l'explication est juste. Réponds ok=false au moindre doute.

${JSON.stringify(items.map((x, index) => ({ index, ...x })))}`, CHECK, 0);
    return new Set((res.verdicts ?? []).filter((v: any) => v.ok).map((v: any) => v.index));
  } catch (e) {
    console.warn("Vérification impossible :", e);
    return new Set(items.map((_, i) => i));
  }
}

function toBank(kind: string, x: any, level: number | null = null): any | null {
  const theme = THEMES.includes(x.theme) ? x.theme : "Culture générale";
  const explanation = clean(x.explanation, 400);
  if (kind === "qcm" || kind === "tower") {
    const correct = clean(x.correct, 80);
    const wrong = (x.wrong ?? []).slice(0, 3).map((w: string) => clean(w, 80));
    if (!x.prompt || !correct || wrong.length < 3) return null;
    if (new Set([correct, ...wrong].map((s) => s.toLowerCase())).size !== 4) return null;
    const choices = shuffle([correct, ...wrong]);
    return { kind, theme, payload: { prompt: clean(x.prompt, 300), choices }, answer: { index: choices.indexOf(correct) }, explanation, level };
  }
  if (kind === "tf") {
    if (!x.statement || typeof x.truth !== "boolean") return null;
    return { kind, theme, payload: { statement: clean(x.statement, 200) }, answer: { truth: x.truth }, explanation };
  }
  if (kind === "number") {
    const value = Number(x.value);
    let tolerance = Math.abs(Number(x.tolerance));
    if (!x.prompt || !Number.isFinite(value) || !Number.isFinite(tolerance) || tolerance <= 0) return null;
    // Marge minimale : 10 ans pour une date, 10 % de la valeur sinon.
    tolerance = /ann/i.test(String(x.unit)) ? Math.max(tolerance, 10) : Math.max(tolerance, Math.abs(value) * 0.1, 1);
    return { kind, theme, payload: { prompt: clean(x.prompt, 300), unit: clean(x.unit, 30) },
             answer: { value, tolerance }, explanation };
  }
  if (kind === "chrono") {
    const items = (x.items ?? []).slice(0, 4).map((i: any) => ({ label: clean(i.label, 70), year: Math.round(Number(i.year)) }));
    if (items.length !== 4 || items.some((i: any) => !i.label || !Number.isFinite(i.year))) return null;
    if (new Set(items.map((i: any) => i.year)).size !== 4) return null;
    const shown = shuffle(items);
    const order = [...shown.keys()].sort((a, b) => shown[a].year - shown[b].year);
    const fmt = (y: number) => (y < 0 ? `${-y} av. J.-C.` : String(y));
    const recap = order.map((i) => `${shown[i].label} (${fmt(shown[i].year)})`).join(", puis ");
    return { kind, theme, payload: { prompt: clean(x.prompt || "Du plus ancien au plus récent", 120), items: shown.map((i: any) => i.label) },
             answer: { order, years: shown.map((i: any) => i.year) }, explanation: clean(`Ordre : ${recap}. ${explanation}`, 600) };
  }
  return null;
}

Deno.serve(async (req) => {
  if (!GEMINI_KEY) return json({ error: "Secret GEMINI_API_KEY manquant" }, 500);
  let body: any = {};
  try { body = await req.json(); } catch { /* vide */ }

  const { data: counts } = await db.rpc("bank_counts");
  const have = (k: string) => Number(counts?.[k] ?? 0);
  let kind: string | undefined = typeof body.kind === "string" && (TARGET[body.kind] || body.kind === "tower") ? body.kind : undefined;
  let level: number | null = kind === "tower" ? Math.min(5, Math.max(1, Number(body.level) || 1)) : null;
  let theme: string | null = kind === "qcm" && THEMES.includes(body.theme) ? body.theme : null;

  // La tour passe en premier : un niveau dont le stock est bas est servi avant tout le reste.
  if (!kind) {
    const { data: needs } = await db.rpc("tower_needs");
    const low = (needs ?? []).find((n: any) => n.stock < 30);
    if (low) { kind = "tower"; level = low.level; }
  }
  // Ensuite, chaque thème doit avoir au moins 12 QCM pour l'entraînement.
  if (!kind) {
    const { data: rows } = await db.from("bank_questions").select("theme").eq("kind", "qcm");
    const per: Record<string, number> = Object.fromEntries(THEMES.map((t) => [t, 0]));
    (rows ?? []).forEach((r: any) => { if (r.theme in per) per[r.theme]++; });
    const poor = THEMES.filter((t) => per[t] < 12).sort((a, b) => per[a] - per[b]);
    if (poor.length) { kind = "qcm"; theme = poor[0]; }
  }
  if (!kind) {
    const needy = Object.keys(TARGET).filter((k) => have(k) < TARGET[k])
      .sort((a, b) => have(a) / TARGET[a] - have(b) / TARGET[b]);
    kind = needy[0];
  }
  if (!kind) return json({ status: "full", counts });

  try {
    const { data: recent } = kind === "tower"
      ? await db.rpc("tower_recent", { p_level: level, p_limit: 150 })
      : await db.rpc("bank_recent", { p_kind: kind, p_limit: 200 });
    const prompt = kind === "tower" ? towerPrompt(level!, 25, recent ?? [])
      : genPrompt(kind, theme ? 15 : BATCH[kind], recent ?? [], theme);
    const gen = await gemini(prompt, SCHEMAS[kind], 1.0);
    const raw = (gen.items ?? []).filter((x: any) => x && typeof x === "object");
    const ok = await verify(kind, raw);
    const rows = raw.filter((_: any, i: number) => ok.has(i)).map((x: any) => toBank(kind!, x, level)).filter(Boolean);
    const { data: n, error } = await db.rpc("ingest_bank", { p_items: rows });
    if (error) throw new Error(error.message);
    return json({ status: "filled", kind, level, theme, generated: raw.length, kept: n });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e), kind }, 500);
  }
});
