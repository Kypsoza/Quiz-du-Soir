// =====================================================================
// Quiz du Soir — notifications push
// =====================================================================
import { sb, rpc, toast, store, esc } from './core.js?v=6';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function keyBytes(b64) {
  const s = b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4);
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg || navigator.serviceWorker.register('sw.js');
}

export async function pushStatus() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await registration().catch(() => null);
  if (!reg) return 'unsupported';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

export async function enablePush() {
  if (!pushSupported()) {
    throw new Error(isIOS() && !isStandalone()
      ? "Sur iPhone, installe d'abord l'application (Partager → Sur l'écran d'accueil), puis active les notifications depuis l'appli."
      : 'Ton navigateur ne gère pas les notifications.');
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications refusées. Tu peux les autoriser dans les réglages du site de ton navigateur.');
  let key = await rpc('vapid_public_key');
  if (!key) {
    const { data } = await sb.functions.invoke('send-push', { body: { type: 'init' } });
    key = data?.publicKey;
  }
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  const j = sub.toJSON();
  await rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ua: navigator.userAgent });
}

export async function disablePush() {
  const reg = await registration();
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await rpc('delete_push_subscription', { p_endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
}

// Si l'appareil est déjà abonné, on s'assure que le serveur le connaît (changement de compte, réinstallation…).
export async function syncPush() {
  try {
    if ((await pushStatus()) !== 'on') return;
    const sub = await (await registration()).pushManager.getSubscription();
    const j = sub.toJSON();
    await rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ua: navigator.userAgent });
  } catch { /* rien */ }
}

// ---------------------------------------------------------------------
// Carte d'invitation sur l'accueil
// ---------------------------------------------------------------------
export async function pushInviteHtml() {
  if (!pushSupported() || store('qds-push-later')) return '';
  const st = await pushStatus();
  if (st !== 'off') return '';
  return `<section class="panel push-card" data-push-card>
    <div class="row"><span class="bell" aria-hidden="true">${bell}</span>
      <div><h3>Ne rate plus aucun quiz</h3>
        <p class="muted small">Reçois une notification à 9h, à 19h, quand un ami te défie et pour les nouveautés.</p></div></div>
    <div class="row" style="margin-top:12px">
      <button class="btn btn-lamp btn-sm" data-push-on>Activer les notifications</button>
      <button class="link" data-push-later>Plus tard</button>
    </div></section>`;
}

export function bindPushInvite() {
  document.querySelector('[data-push-on]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await enablePush();
      toast('Notifications activées');
      document.querySelector('[data-push-card]')?.remove();
    } catch (err) { toast(err.message); e.target.disabled = false; }
  });
  document.querySelector('[data-push-later]')?.addEventListener('click', () => {
    store('qds-push-later', '1');
    document.querySelector('[data-push-card]')?.remove();
  });
}

const bell = '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/></svg>';

// ---------------------------------------------------------------------
// Réglages dans le profil
// ---------------------------------------------------------------------
const PREFS = [
  ['quiz', 'Ouverture des quiz', '9h, 19h et le grand défi du dimanche'],
  ['duel', 'Défis en duel', 'Quand un ami te défie'],
  ['news', 'Nouveautés', 'Nouveaux modes et annonces du site'],
];

export async function pushSettingsHtml() {
  const st = await pushStatus();
  const data = await rpc('push_prefs').catch(() => null);
  const prefs = data?.prefs ?? { quiz: true, duel: true, news: true };
  const statusText = {
    on: 'Activées sur cet appareil.',
    off: 'Désactivées sur cet appareil.',
    denied: 'Bloquées par ton navigateur : autorise-les dans les réglages du site, puis reviens ici.',
    unsupported: isIOS() && !isStandalone()
      ? "Sur iPhone, installe d'abord l'application, puis active les notifications depuis l'appli."
      : 'Ce navigateur ne gère pas les notifications.',
  }[st];
  return `<section class="panel stack" id="push-settings">
    <div class="row between"><h2>Notifications</h2>
      ${st === 'on' ? '<button class="btn btn-sm btn-ghost" data-push-off>Désactiver</button>'
        : st === 'off' ? '<button class="btn btn-sm btn-lamp" data-push-on2>Activer</button>' : ''}</div>
    <p class="muted small">${esc(statusText)}${data?.devices > 1 ? ` ${data.devices} appareils abonnés.` : ''}</p>
    <div class="prefs">${PREFS.map(([k, t, d]) => `<label class="pref">
      <span><b>${esc(t)}</b><br><span class="muted small">${esc(d)}</span></span>
      <input type="checkbox" class="switch" data-pref="${k}" ${prefs[k] !== false ? 'checked' : ''}></label>`).join('')}</div>
    ${st === 'on' ? '<button class="link" data-push-test>Envoyer une notification de test</button>' : ''}
  </section>`;
}

export function bindPushSettings(refresh) {
  const box = document.getElementById('push-settings');
  if (!box) return;
  box.querySelector('[data-push-on2]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await enablePush(); toast('Notifications activées'); refresh(); } catch (err) { toast(err.message); e.target.disabled = false; }
  });
  box.querySelector('[data-push-off]')?.addEventListener('click', async () => {
    await disablePush(); toast('Notifications désactivées sur cet appareil'); refresh();
  });
  box.querySelector('[data-push-test]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const { data, error } = await sb.functions.invoke('send-push', { body: { type: 'test' } });
    e.target.disabled = false;
    toast(error ? "L'envoi a échoué" : data.sent ? 'Notification envoyée' : 'Aucun appareil joignable');
  });
  box.querySelectorAll('[data-pref]').forEach((c) => c.addEventListener('change', async () => {
    const prefs = {};
    box.querySelectorAll('[data-pref]').forEach((x) => { prefs[x.dataset.pref] = x.checked; });
    await rpc('set_push_prefs', { p_prefs: prefs }).then(() => toast('Préférences enregistrées')).catch((e) => toast(e.message));
  }));
}
