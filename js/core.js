// =====================================================================
// Quiz du Soir — outils partagés (client Supabase, affichage, formats)
// =====================================================================
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
});

export const $view = document.getElementById('view');
const $tabbar = document.getElementById('tabbar');
const $toast = document.getElementById('toast');

// État partagé entre les écrans
export const state = { me: null, serverOffset: 0, cleanups: [], routeToken: 0 };

export const THEMES = [
  'Maths du quotidien', 'Sciences', 'Histoire', 'Géographie', 'Littérature & Arts',
  'Cinéma & Musique', 'Nature & Animaux', 'Sport', 'Astronomie', 'Gastronomie', 'Technologies',
  'Langue française', 'Mythologie', 'Jeux vidéo & pop culture', 'Économie & vie pratique',
];

export const SLOT = {
  matin: { name: 'Quiz du matin', short: 'Matin', hour: '9h' },
  soir: { name: 'Quiz du soir', short: 'Soir', hour: '19h' },
  defi: { name: 'Grand défi du dimanche', short: 'Défi', hour: '10h' },
};

// ---------------------------------------------------------------------
// Texte et formats
// ---------------------------------------------------------------------
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Texte brut sans espaces insécables ni caractères invisibles (copie WhatsApp/Discord propre).
export const plain = (s) => String(s ?? '')
  .replace(/[    ]/g, ' ')
  .replace(/[​-‍⁠﻿]/g, '');

export const fmtNum = (n) => plain(Number(n || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 }));
export const nowServer = () => Date.now() + state.serverOffset;
export const siteUrl = () => location.origin + location.pathname;

export function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  } catch { return null; }
  return null;
}

export function parseDay(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
export const fmtDay = (iso, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  plain(parseDay(iso).toLocaleDateString('fr-FR', opts));
export const fmtShort = (iso) => plain(parseDay(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }));

export function parisToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(nowServer()));
}
export function parisHour() {
  return Number(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: 'numeric', hour12: false })
    .format(new Date(nowServer())));
}
export function countdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (x) => String(x).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(r)}`;
}
export function durationText(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

// ---------------------------------------------------------------------
// Serveur
// ---------------------------------------------------------------------
export async function rpc(name, args = {}) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(error.message || 'Erreur serveur');
  return data;
}

// ---------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------
let toastTimer;
export function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 2600);
}

export async function copyText(text) {
  const clean = plain(text);
  try {
    await navigator.clipboard.writeText(clean);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = clean; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast('Copié');
}

export async function shareText(text) {
  const clean = plain(text);
  if (navigator.share) {
    try { await navigator.share({ text: clean }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copyText(clean);
}

export function onLeave(fn) { state.cleanups.push(fn); }

export const spinner = '<div class="boot"><div class="spinner" aria-label="Chargement"></div></div>';

export function render(html, { tab = null } = {}) {
  $view.innerHTML = html;
  $view.classList.toggle('no-tabs', !tab);
  $tabbar.hidden = !tab;
  $tabbar.querySelectorAll('a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

export function setTheme(t) {
  document.documentElement.dataset.theme = t;
  store('qds-theme', t);
  document.querySelector('meta[name="theme-color"]').content = t === 'light' ? '#f4f2fc' : '#17142f';
}

// Chrono circulaire réutilisable
export function timerHtml(seconds, id = 'timer') {
  const R = 22, C = 2 * Math.PI * R;
  return `<div class="timer" id="${id}" role="timer" aria-label="Temps restant">
    <svg viewBox="0 0 52 52"><circle class="track" cx="26" cy="26" r="${R}"/>
      <circle class="bar" cx="26" cy="26" r="${R}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="0"/></svg>
    <b>${seconds}</b></div>`;
}

// Lance l'animation d'un chrono. elapsedMs = temps déjà écoulé (mesuré par le serveur).
// Renvoie une fonction d'arrêt.
export function runTimer(el, seconds, elapsedMs, onEnd, { lowAt = 5 } = {}) {
  const bar = el.querySelector('.bar');
  const txt = el.querySelector('b');
  const C = Number(bar.getAttribute('stroke-dasharray'));
  const t0 = performance.now() - elapsedMs;
  let raf = 0; let stopped = false;
  const frame = () => {
    if (stopped) return;
    const left = seconds - (performance.now() - t0) / 1000;
    if (left <= 0) {
      bar.style.strokeDashoffset = String(C);
      el.classList.add('over');
      txt.textContent = '0';
      onEnd?.();
      return;
    }
    bar.style.strokeDashoffset = String(C * (1 - left / seconds));
    txt.textContent = String(Math.ceil(left));
    el.classList.toggle('low', left <= lowAt);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  const stop = () => { stopped = true; cancelAnimationFrame(raf); };
  onLeave(stop);
  return stop;
}
