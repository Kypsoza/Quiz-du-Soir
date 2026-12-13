// =====================================================================
// Quiz du Soir — notifications push (Web Push, RFC 8291 + VAPID RFC 8292)
//
//   { type: "quiz" }            pg_cron, toutes les 5 min : annonce un quiz qui vient d'ouvrir
//   { type: "duel", duel_id }   create_duel : prévient l'adversaire
//   { type: "news", title, body }   admin : annonce une nouveauté à tout le monde
//   { type: "test" }            joueur connecté : notification de test sur ses appareils
//   { type: "init" }            crée les clés VAPID si besoin et renvoie la clé publique
//
// Chaque annonce est enregistrée dans notification_log : elle n'est jamais envoyée deux fois.
// Les clés VAPID sont générées ici au premier lancement ; la clé privée ne quitte pas le serveur.
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const SITE = "https://kypsoza.github.io/Quiz-du-Soir/";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

// ---------------------------------------------------------------------
// Chiffrement Web Push (vérifié contre une implémentation indépendante)
// ---------------------------------------------------------------------
const enc = new TextEncoder();
const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ub64u = (s: string) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
const concat = (...a: Uint8Array[]) => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) { out.set(x, o); o += x.length; }
  return out;
};
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}
async function encryptPayload(p256dh: string, auth: string, payload: string) {
  const uaPublic = ub64u(p256dh);
  const authSecret = ub64u(auth);
  const asKeys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeys.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key,
    concat(enc.encode(payload), new Uint8Array([2]))));
  const header = new Uint8Array(86);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, ct);
}

type Vapid = { publicKey: string; jwk: JsonWebKey; signKey: CryptoKey };
let vapidCache: Vapid | null = null;
async function vapid(): Promise<Vapid> {
  if (vapidCache) return vapidCache;
  let { data: stored } = await db.rpc("get_app_secret", { p_key: "vapid" });
  if (!stored) {
    const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const value = JSON.stringify({
      publicKey: b64u(await crypto.subtle.exportKey("raw", k.publicKey)),
      jwk: await crypto.subtle.exportKey("jwk", k.privateKey),
    });
    await db.rpc("set_app_secret", { p_key: "vapid", p_value: value });
    ({ data: stored } = await db.rpc("get_app_secret", { p_key: "vapid" }));
  }
  const v = JSON.parse(stored);
  await db.rpc("set_app_secret", { p_key: "vapid_public", p_value: v.publicKey });
  const signKey = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  vapidCache = { publicKey: v.publicKey, jwk: v.jwk, signKey };
  return vapidCache;
}
async function vapidHeader(endpoint: string) {
  const v = await vapid();
  const h = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const c = b64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE,
  })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.signKey, enc.encode(`${h}.${c}`));
  return `vapid t=${h}.${c}.${b64u(sig)}, k=${v.publicKey}`;
}

// ---------------------------------------------------------------------
// Envoi
// ---------------------------------------------------------------------
type Sub = { endpoint: string; p256dh: string; auth: string; user_id: string };
type Msg = { title: string; body: string; url: string; tag: string };

async function sendAll(subs: Sub[], msg: Msg) {
  let sent = 0, removed = 0;
  const payload = JSON.stringify(msg);
  await Promise.all(subs.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, {
        method: "POST",
        headers: {
          Authorization: await vapidHeader(s.endpoint),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: "43200",
          Urgency: "high",
        },
        body: await encryptPayload(s.p256dh, s.auth, payload),
      });
      if (res.status === 404 || res.status === 410) {
        await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
        removed++;
      } else if (res.ok) {
        sent++;
        await db.from("push_subscriptions").update({ last_ok_at: new Date().toISOString() }).eq("endpoint", s.endpoint);
      } else {
        console.warn("Push refusé", res.status, await res.text());
      }
    } catch (e) {
      console.warn("Push en échec", e);
    }
  }));
  return { sent, removed };
}

async function subscribers(pref: "quiz" | "duel" | "news", userId?: string): Promise<Sub[]> {
  let q = db.from("push_subscriptions").select("endpoint, p256dh, auth, user_id, profiles!inner(is_member, push_prefs)");
  if (userId) q = q.eq("user_id", userId);
  const { data } = await q;
  return (data ?? []).filter((r: any) => r.profiles?.is_member && r.profiles?.push_prefs?.[pref] !== false);
}

// Réserve une annonce ; false si elle a déjà été envoyée.
async function claim(key: string) {
  const { data } = await db.from("notification_log").upsert({ key }, { onConflict: "key", ignoreDuplicates: true }).select();
  return (data ?? []).length > 0;
}
async function logSent(key: string, n: number) {
  await db.from("notification_log").update({ sent: n }).eq("key", key);
}

async function currentUser(req: Request) {
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (token.split(".").length !== 3) return null;
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return null;
  const { data: adm } = await db.rpc("check_admin", { p_uid: data.user.id });
  return { id: data.user.id, admin: adm === true };
}

const QUIZ_TEXT: Record<string, { title: string; body: string }> = {
  matin: { title: "Le quiz du matin est ouvert", body: "10 nouvelles questions t'attendent. Bonne chance !" },
  soir: { title: "Le quiz du soir est ouvert", body: "10 questions, 20 secondes chacune. À toi de jouer !" },
  defi: { title: "Le grand défi du dimanche est ouvert", body: "20 questions difficiles, points doublés. Qui sera le plus fort ?" },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {};
  try { body = await req.json(); } catch { /* vide */ }

  if (body.type === "init") return json({ publicKey: (await vapid()).publicKey });

  if (body.type === "quiz") {
    const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: quizzes } = await db.from("quizzes").select("id, slot, quiz_date, publish_at")
      .eq("status", "ready").lte("publish_at", new Date().toISOString()).gte("publish_at", since);
    const out: any[] = [];
    for (const q of quizzes ?? []) {
      const key = `quiz:${q.id}`;
      if (!(await claim(key))) continue;
      const t = QUIZ_TEXT[q.slot] ?? QUIZ_TEXT.soir;
      const r = await sendAll(await subscribers("quiz"), { ...t, url: `${SITE}#/jouer/${q.id}`, tag: key });
      await logSent(key, r.sent);
      out.push({ key, ...r });
    }
    return json({ status: "ok", announced: out });
  }

  if (body.type === "duel") {
    const id = Number(body.duel_id);
    const { data: d } = await db.from("duels").select("id, challenger, opponent, created_at").eq("id", id).maybeSingle();
    if (!d || Date.now() - new Date(d.created_at).getTime() > 15 * 60 * 1000) return json({ status: "ignored" });
    const key = `duel:${d.id}`;
    if (!(await claim(key))) return json({ status: "already" });
    const { data: ch } = await db.from("profiles").select("pseudo").eq("id", d.challenger).maybeSingle();
    const r = await sendAll(await subscribers("duel", d.opponent), {
      title: `${ch?.pseudo ?? "Un ami"} te défie en duel`,
      body: "10 questions, mêmes règles que le quiz du jour. Relève le défi !",
      url: `${SITE}#/jeu/duel/${d.id}`, tag: key,
    });
    await logSent(key, r.sent);
    return json({ status: "ok", ...r });
  }

  const user = await currentUser(req);

  if (body.type === "test") {
    if (!user) return json({ error: "Connexion requise" }, 401);
    const { data: subs } = await db.from("push_subscriptions").select("endpoint, p256dh, auth, user_id").eq("user_id", user.id);
    const r = await sendAll((subs ?? []) as Sub[], {
      title: "Les notifications fonctionnent", body: "Tu seras prévenu à l'ouverture de chaque quiz.",
      url: SITE, tag: "test",
    });
    return json({ status: "ok", ...r });
  }

  if (body.type === "news") {
    if (!user?.admin) return json({ error: "Réservé à l'admin" }, 403);
    const title = String(body.title ?? "").trim().slice(0, 80);
    const text = String(body.body ?? "").trim().slice(0, 240);
    if (!title || !text) return json({ error: "Titre et message obligatoires" }, 400);
    const key = `news:${Date.now()}`;
    await claim(key);
    const r = await sendAll(await subscribers("news"), { title, body: text, url: SITE, tag: key });
    await logSent(key, r.sent);
    return json({ status: "ok", ...r });
  }

  return json({ error: "Type inconnu" }, 400);
});
