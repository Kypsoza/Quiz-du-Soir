// =====================================================================
// Quiz du Soir — application (HTML/CSS/JS sans framework)
// =====================================================================
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY, QUESTION_SECONDS } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
});

const $view = document.getElementById('view');
const $tabbar = document.getElementById('tabbar');
const $toast = document.getElementById('toast');

let me = null;
let serverOffset = 0;              // décalage horloge serveur - horloge locale (ms)
let routeToken = 0;
let cleanups = [];

// ---------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Texte brut sans espaces insécables ni caractères invisibles (copie WhatsApp/Discord propre).
const plain = (s) => String(s ?? '')
  .replace(/[    ]/g, ' ')
  .replace(/[​-‍⁠﻿]/g, '');

const fmtNum = (n) => plain(Number(n || 0).toLocaleString('fr-FR'));
const nowServer = () => Date.now() + serverOffset;
const siteUrl = () => location.origin + location.pathname;

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  } catch { return null; }
}

function parseDay(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
const fmtDay = (iso, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  plain(parseDay(iso).toLocaleDateString('fr-FR', opts));
const fmtShort = (iso) => plain(parseDay(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }));

function parisToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(nowServer()));
}
function parisHour() {
  return Number(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: 'numeric', hour12: false })
    .format(new Date(nowServer())));
}

function countdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (x) => String(x).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(r)}`;
}
function durationText(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

async function rpc(name, args = {}) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(error.message || 'Erreur serveur');
  return data;
}

let toastTimer;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 2600);
}

async function copyText(text) {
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

async function shareText(text) {
  const clean = plain(text);
  if (navigator.share) {
    try { await navigator.share({ text: clean }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copyText(clean);
}

function onLeave(fn) { cleanups.push(fn); }
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  store('qds-theme', t);
  document.querySelector('meta[name="theme-color"]').content = t === 'light' ? '#f4f2fc' : '#17142f';
}

const spinner = '<div class="boot"><div class="spinner" aria-label="Chargement"></div></div>';
function render(html, { tab = null } = {}) {
  $view.innerHTML = html;
  $view.classList.toggle('no-tabs', !tab);
  $tabbar.hidden = !tab;
  $tabbar.querySelectorAll('a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

// ---------------------------------------------------------------------
// Démarrage et authentification
// ---------------------------------------------------------------------
async function boot() {
  const params = new URLSearchParams(location.search);
  if (params.get('invite')) store('qds-invite', params.get('invite').toUpperCase());

  const { data: { session } } = await sb.auth.getSession();
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  if (!session) return viewLogin();
  await loadMe();
}

async function loadMe() {
  try {
    me = await rpc('me');
  } catch (e) {
    render(`<div class="welcome"><p class="error">${esc(e.message)}</p>
      <button class="btn" id="out">Se déconnecter</button></div>`);
    return bindLogout();
  }
  if (!me) {
    render(`<div class="welcome"><p>Ton profil n'a pas pu être créé. Reconnecte-toi.</p>
      <button class="btn" id="out">Se déconnecter</button></div>`);
    return bindLogout();
  }
  if (!me.is_member || !me.pseudo) return viewOnboarding();
  route();
}

function bindLogout() {
  document.getElementById('out')?.addEventListener('click', async () => {
    await sb.auth.signOut();
    me = null;
    location.hash = '#/';
    viewLogin();
  });
}

sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') { me = null; viewLogin(); }
});

const googleIcon = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

function viewLogin() {
  render(`
    <div class="welcome">
      <section class="sky night">
        <div class="stars"></div>
        <div class="sky-content">
          <h1 class="sky-title">Quiz du Soir</h1>
          <p>Dix questions de culture générale, chaque soir à 19h. Sur invitation, entre amis.</p>
        </div>
      </section>
      <div class="stack">
        <button class="btn btn-block google-btn" id="google">${googleIcon} Continuer avec Google</button>
        <p class="muted small" style="text-align:center">Il te faudra un code d'invitation pour ta première connexion.</p>
        <p class="small" style="text-align:center"><a class="link" href="confidentialite.html">Règles de confidentialité</a></p>
      </div>
    </div>`);
  document.getElementById('google').addEventListener('click', async () => {
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: siteUrl() },
    });
    if (error) toast(error.message);
  });
}

function viewOnboarding() {
  const needCode = !me.is_member;
  const savedCode = store('qds-invite') || '';
  render(`
    <div class="welcome">
      <div class="stack">
        <h1>${needCode ? 'Bienvenue !' : 'Choisis ton pseudo'}</h1>
        <p class="muted">${needCode
          ? "Entre le code d'invitation qu'on t'a envoyé, puis choisis le pseudo qui apparaîtra dans les classements."
          : 'Il apparaîtra dans les classements. Tu pourras le changer plus tard dans ton profil.'}</p>
      </div>
      <form id="join" class="stack" novalidate>
        ${needCode ? `<label class="field"><span>Code d'invitation</span>
          <input class="input code-input" name="code" maxlength="12" autocomplete="off" value="${esc(savedCode)}" required></label>` : ''}
        <label class="field"><span>Pseudo</span>
          <input class="input" name="pseudo" minlength="3" maxlength="20" autocomplete="nickname" required></label>
        <p class="error" id="err"></p>
        <button class="btn btn-lamp btn-block" type="submit">${needCode ? 'Rejoindre le quiz' : 'Enregistrer'}</button>
        <button class="link" type="button" id="out">Utiliser un autre compte Google</button>
      </form>
    </div>`);
  bindLogout();
  const form = document.getElementById('join');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const fd = new FormData(form);
    try {
      me = needCode
        ? await rpc('join_with_invite', { p_code: fd.get('code'), p_pseudo: fd.get('pseudo') })
        : await rpc('set_pseudo', { p_pseudo: fd.get('pseudo') });
      store('qds-invite', null);
      location.hash = '#/';
      route();
    } catch (err) {
      document.getElementById('err').textContent = err.message;
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------
// Routeur
// ---------------------------------------------------------------------
const routes = [
  [/^#?\/?$/, viewHome, 'home'],
  [/^#\/jouer\/(\d+)$/, viewPlay, null],
  [/^#\/correction\/(\d+)$/, viewReview, 'archives'],
  [/^#\/archives$/, viewArchives, 'archives'],
  [/^#\/classement$/, viewBoard, 'classement'],
  [/^#\/profil$/, viewProfile, 'profil'],
  [/^#\/admin$/, viewAdmin, 'profil'],
  [/^#\/didacticiel$/, viewTutorial, null],
];

async function route() {
  cleanups.forEach((f) => { try { f(); } catch { /* rien */ } });
  cleanups = [];
  if (!me || !me.is_member || !me.pseudo) return;
  const token = ++routeToken;
  const alive = () => token === routeToken;
  const tutoKey = `qds-tuto-${me.id}`;
  if (!store(tutoKey) && location.hash !== '#/didacticiel') {
    store(tutoKey, 'pending');
    location.replace('#/didacticiel');
    return;
  }
  const hash = location.hash || '#/';
  const match = routes.find(([re]) => re.test(hash)) || routes[0];
  const args = hash.match(match[0])?.slice(1) ?? [];
  render(spinner, { tab: match[2] });
  try {
    await match[1](alive, ...args);
  } catch (e) {
    if (!alive()) return;
    render(`<div class="empty stack"><p class="error">${esc(e.message)}</p>
      <a class="btn" href="#/">Retour à l'accueil</a></div>`, { tab: match[2] });
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------------
// Accueil
// ---------------------------------------------------------------------
async function viewHome(alive) {
  const [list, stats, board] = await Promise.all([
    rpc('list_quizzes'), rpc('my_stats'), rpc('leaderboard', { p_period: 'day' }).catch(() => null),
  ]);
  if (!alive()) return;
  serverOffset = new Date(list.now).getTime() - Date.now();

  const latest = list.quizzes[0];
  const latestOpen = latest && new Date(latest.on_time_until).getTime() > nowServer();
  const att = latest?.attempt;
  const nextAt = new Date(list.next_publish).getTime();
  const isToday = latest && latest.date === parisToday();
  const toCatchUp = list.quizzes.filter((q) => !q.attempt?.finished && q !== (latestOpen ? latest : null)).length;

  let hero;
  if (latestOpen && !att?.finished) {
    hero = `
      <section class="sky night">
        <div class="stars"></div>
        <div class="sky-content">
          <h1 class="sky-title">${att ? 'Ta partie t\'attend' : 'Le quiz est ouvert'}</h1>
          <p>${isToday
            ? '10 questions, 20 secondes chacune. Plus tu réponds vite, plus tu marques de points.'
            : `Le quiz d'hier soir compte encore pour le classement jusqu'à 19h.`}</p>
          <a class="btn btn-lamp btn-block" href="#/jouer/${latest.id}">${att ? 'Reprendre' : 'Jouer'}</a>
        </div>
      </section>`;
  } else if (latestOpen && att?.finished) {
    hero = `
      <section class="sky night">
        <div class="stars"></div>
        <div class="sky-content">
          <div class="clock">${fmtNum(att.score)}</div>
          <p>points ce soir, ${att.correct}/10 bonnes réponses. Prochain quiz dans <b id="next-in">${durationText(nextAt - nowServer())}</b>.</p>
          <div class="row wrap">
            <a class="btn btn-lamp" href="#/correction/${latest.id}">Voir la correction</a>
            <button class="btn btn-ghost" id="share">Partager</button>
          </div>
        </div>
      </section>`;
  } else {
    hero = `
      <section class="sky" id="sky">
        <div class="sky-content">
          <p style="margin:0 0 6px">Prochain quiz dans</p>
          <div class="clock" id="clock">${countdown(nextAt - nowServer())}</div>
          <p>Rendez-vous à 19h pour 10 nouvelles questions.</p>
        </div>
      </section>`;
  }

  const top = (board?.rows ?? []).slice(0, 5);
  render(`
    <div class="stack-lg">
      <div class="page-head">
        <div>
          <h1>${parisHour() < 18 ? 'Bonjour' : 'Bonsoir'} ${esc(me.pseudo)}</h1>
        </div>
      </div>
      ${hero}
      <div class="stats">
        <div class="stat hot"><b>${stats.streak}</b><span>soirs d'affilée</span></div>
        <div class="stat"><b>${stats.best_streak}</b><span>meilleure série</span></div>
        <div class="stat"><b>${stats.played}</b><span>quiz joués</span></div>
      </div>
      ${toCatchUp ? `<a class="panel row between" href="#/archives" style="text-decoration:none">
          <span><b>${toCatchUp} quiz à rattraper</b><br><span class="muted small">Ils comptent à 50 % au classement général.</span></span>
          <span class="chip todo">Voir</span></a>` : ''}
      <section class="stack">
        <div class="row between">
          <h2>${board?.date ? `Classement du ${fmtDay(board.date, { day: 'numeric', month: 'long' })}` : 'Classement du soir'}</h2>
          <a class="link" href="#/classement">Tout voir</a>
        </div>
        ${top.length ? `<ol class="list panel panel-tight">${top.map(rowHtml).join('')}</ol>`
          : `<div class="panel empty">Personne n'a encore terminé ce quiz.</div>`}
      </section>
    </div>`, { tab: 'home' });

  document.getElementById('share')?.addEventListener('click', async () => {
    const review = await rpc('attempt_review', { p_quiz_id: latest.id });
    shareText(shareMessage(review));
  });

  // Compte à rebours + soleil qui descend vers l'horizon.
  const sky = document.getElementById('sky');
  const clock = document.getElementById('clock');
  const nextIn = document.getElementById('next-in');
  const tick = () => {
    const left = nextAt - nowServer();
    if (left <= 0) { route(); return; }
    if (clock) clock.textContent = countdown(left);
    if (nextIn) nextIn.textContent = durationText(left);
    if (sky) sky.style.setProperty('--sun', String(1 - Math.min(left, 8 * 3600e3) / (8 * 3600e3)));
  };
  tick();
  const iv = setInterval(tick, 1000);
  onLeave(() => clearInterval(iv));
}

function rowHtml(r) {
  const rk = r.rank <= 3 ? ` r${r.rank}` : '';
  return `<li class="${r.is_me ? 'me' : ''}">
    <span class="rank${rk}">${r.rank}</span>
    <span class="who">${esc(r.pseudo)}${r.is_me ? ' <span class="muted small">(toi)</span>' : ''}</span>
    ${r.played > 1 ? `<span class="muted small">${r.played} quiz</span>` : `<span class="muted small">${r.correct}/10</span>`}
    <span class="pts">${fmtNum(r.score)}</span>
  </li>`;
}

function shareMessage(review) {
  const grid = review.questions.map((q) => (q.is_correct ? '🟩' : '🟥')).join('');
  const late = review.is_late ? ' (rattrapage)' : '';
  return `Quiz du Soir du ${fmtShort(review.date)}${late}\n` +
    `${review.correct}/${review.questions.length} bonnes réponses, ${fmtNum(review.score)} points\n` +
    `${grid}\n${siteUrl()}`;
}

// ---------------------------------------------------------------------
// Jeu
// ---------------------------------------------------------------------
async function viewPlay(alive, quizId) {
  const st = await rpc('start_attempt', { p_quiz_id: Number(quizId) });
  if (!alive()) return;
  if (st.finished) { location.replace(`#/correction/${quizId}`); return; }

  const marks = Array.from({ length: st.total }, (_, i) => (i < st.answered ? 'done' : ''));
  let score = st.score;
  let raf = 0;
  onLeave(() => cancelAnimationFrame(raf));
  let keyHandler = null;
  onLeave(() => keyHandler && document.removeEventListener('keydown', keyHandler));

  const progressHtml = (current) => marks.map((m, i) =>
    `<i class="${m || (i === current ? 'now' : '')}"></i>`).join('');

  async function next() {
    const q = await rpc('next_question', { p_attempt_id: st.attempt_id });
    if (!alive()) return;
    if (q.done) return showEnd();
    showQuestion(q);
  }

  function showQuestion(q) {
    const idx = q.position - 1;
    const R = 22, C = 2 * Math.PI * R;
    render(`
      <div class="play-top">
        <a class="link" href="#/" aria-label="Quitter le quiz">Quitter</a>
        <div class="progress" aria-hidden="true">${progressHtml(idx)}</div>
        <span class="score-pill" aria-label="Score">${fmtNum(score)} pts</span>
      </div>
      ${st.is_late ? '<p class="late-note" style="margin:-6px 0 14px">Rattrapage : ce quiz ne compte pas pour le classement du jour, et à 50 % au classement général.</p>' : ''}
      <article class="q-card">
        <div class="q-head">
          <span class="q-theme">${esc(q.theme)} · ${q.position}/${q.total}</span>
          <div class="timer" id="timer" role="timer" aria-label="Temps restant">
            <svg viewBox="0 0 52 52"><circle class="track" cx="26" cy="26" r="${R}"/>
              <circle class="bar" id="bar" cx="26" cy="26" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg>
            <b id="secs">${QUESTION_SECONDS}</b>
          </div>
        </div>
        <h2 class="q-text">${esc(q.prompt)}</h2>
        <div class="choices" id="choices">
          ${q.choices.map((c, i) => `<button class="choice" data-i="${i}">
            <span class="key">${'ABCD'[i]}</span><span>${esc(c)}</span></button>`).join('')}
        </div>
        <p class="late-note" id="overtime" hidden>Temps écoulé : une bonne réponse rapporte encore 100 points, sans bonus.</p>
        <div id="verdict"></div>
      </article>`);

    const timer = document.getElementById('timer');
    const bar = document.getElementById('bar');
    const secs = document.getElementById('secs');
    const t0 = performance.now() - q.elapsed_ms;
    let over = false;
    const frame = () => {
      const left = QUESTION_SECONDS - (performance.now() - t0) / 1000;
      if (left <= 0) {
        over = true;
        bar.style.strokeDashoffset = String(C);
        timer.classList.add('over');
        secs.textContent = '0';
        document.getElementById('overtime').hidden = false;
        return;
      }
      bar.style.strokeDashoffset = String(C * (1 - left / QUESTION_SECONDS));
      secs.textContent = String(Math.ceil(left));
      timer.classList.toggle('low', left <= 5);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const buttons = [...document.querySelectorAll('.choice')];
    let sent = false;
    const pick = async (i) => {
      if (sent) return;
      sent = true;
      cancelAnimationFrame(raf);
      buttons.forEach((b) => { b.disabled = true; });
      buttons[i].classList.add('picked');
      let r;
      try {
        r = await rpc('submit_answer', { p_attempt_id: st.attempt_id, p_question_id: q.question_id, p_choice: i });
      } catch (e) {
        if (/déjà répondue/.test(e.message)) return next();
        toast(e.message);
        sent = false;
        buttons.forEach((b) => { b.disabled = false; });
        buttons[i].classList.remove('picked');
        if (!over) raf = requestAnimationFrame(frame);
        return;
      }
      if (!alive()) return;
      document.removeEventListener('keydown', keyHandler);
      score = r.score;
      marks[idx] = r.correct ? 'ok' : 'ko';
      document.querySelector('.score-pill').textContent = `${fmtNum(score)} pts`;
      document.querySelector('.progress').innerHTML = progressHtml(-1);
      buttons.forEach((b, j) => {
        if (j === r.correct_index) b.classList.add('right');
        else if (j === i) b.classList.add('wrong');
        else b.classList.add('dim');
      });
      const pts = r.base + r.bonus;
      document.getElementById('verdict').innerHTML = `
        <div class="verdict ${r.correct ? 'ok' : 'ko'}">
          <h3>${r.correct ? 'Bonne réponse' : 'Raté'} <span class="pts">+${pts}</span></h3>
          ${r.correct ? `<p class="muted small">100 points${r.bonus ? ` + ${r.bonus} de bonus rapidité` : ''}, en ${String(r.elapsed).replace('.', ',')} s</p>` : ''}
          <p>${esc(r.explanation)}</p>
          <div class="row between" style="margin-top:14px">
            <button class="link" id="report">Signaler une erreur</button>
            <button class="btn btn-lamp" id="next">${r.finished ? 'Voir mon résultat' : 'Question suivante'}</button>
          </div>
          <form id="report-form" class="stack" hidden style="margin-top:12px">
            <textarea class="input" name="msg" maxlength="500" placeholder="Qu'est-ce qui ne va pas dans cette question ?" required></textarea>
            <button class="btn btn-sm" type="submit">Envoyer le signalement</button>
          </form>
        </div>`;
      const nextBtn = document.getElementById('next');
      nextBtn.focus({ preventScroll: true });
      nextBtn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      nextBtn.addEventListener('click', () => { nextBtn.disabled = true; next().catch((e) => toast(e.message)); });
      bindReport(q.question_id);
    };
    buttons.forEach((b, i) => b.addEventListener('click', () => pick(i)));
    keyHandler = (e) => {
      const i = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()];
      if (i !== undefined && !e.target.closest('input, textarea')) pick(i);
    };
    document.addEventListener('keydown', keyHandler);
  }

  async function showEnd() {
    const review = await rpc('attempt_review', { p_quiz_id: Number(quizId) });
    if (!alive()) return;
    const total = review.questions.length;
    const msg = review.correct === total ? 'Sans faute !' : review.correct >= 8 ? 'Très belle soirée.'
      : review.correct >= 5 ? 'Pas mal du tout.' : 'Demain sera meilleur.';
    render(`
      <div class="result stack-lg" style="padding-top:20px">
        <div class="stack">
          <p class="muted">${esc(fmtDay(review.date))}</p>
          <div class="big">${fmtNum(review.score)}</div>
          <p><b>points</b>, ${review.correct}/${total} bonnes réponses. ${msg}</p>
          <div class="grid-emoji" aria-hidden="true">${review.questions.map((q) => (q.is_correct ? '🟩' : '🟥')).join('')}</div>
          ${review.is_late ? '<p class="muted small">Rattrapage : compte à 50 % au classement général.</p>' : ''}
        </div>
        <div class="stack">
          <button class="btn btn-lamp btn-block" id="share">Partager mon résultat</button>
          <a class="btn btn-block" href="#/correction/${quizId}">Voir la correction</a>
          <a class="btn btn-ghost btn-block" href="#/classement">Voir le classement</a>
        </div>
      </div>`);
    document.getElementById('share').addEventListener('click', () => shareText(shareMessage(review)));
  }

  await next();
}

function bindReport(questionId) {
  const link = document.getElementById('report');
  const form = document.getElementById('report-form');
  if (!link || !form) return;
  link.addEventListener('click', () => { form.hidden = !form.hidden; if (!form.hidden) form.msg.focus(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await rpc('report_question', { p_question_id: questionId, p_message: form.msg.value });
      form.hidden = true; link.remove();
      toast('Signalement envoyé, merci');
    } catch (err) { toast(err.message); }
  });
}

// ---------------------------------------------------------------------
// Correction
// ---------------------------------------------------------------------
async function viewReview(alive, quizId) {
  const review = await rpc('attempt_review', { p_quiz_id: Number(quizId) });
  if (!alive()) return;
  render(`
    <a class="back" href="#/archives">‹ Archives</a>
    <div class="page-head">
      <div>
        <h1>Correction</h1>
        <p class="muted">${esc(fmtDay(review.date))}${review.score != null ? `, ${fmtNum(review.score)} points, ${review.correct}/${review.questions.length}` : ''}</p>
      </div>
      ${review.score != null ? '<button class="btn btn-sm" id="share">Partager</button>' : ''}
    </div>
    ${review.questions.map((q) => `
      <article class="review-item">
        <div class="row between"><span class="q-theme">${esc(q.theme)}</span>
          ${q.my_choice != null ? `<span class="chip ${q.is_correct ? 'done' : ''}">${q.is_correct ? `+${q.points}` : '0'}</span>` : ''}</div>
        <h3 style="margin-top:6px">${q.position}. ${esc(q.prompt)}</h3>
        <ol>${q.choices.map((c, i) => `<li class="${i === q.correct_index ? 'right' : (i === q.my_choice ? 'wrong' : '')}">${esc(c)}</li>`).join('')}</ol>
        <p class="expl">${esc(q.explanation)}</p>
      </article>`).join('')}`, { tab: 'archives' });
  document.getElementById('share')?.addEventListener('click', () => shareText(shareMessage(review)));
}

// ---------------------------------------------------------------------
// Archives
// ---------------------------------------------------------------------
async function viewArchives(alive) {
  const list = await rpc('list_quizzes');
  if (!alive()) return;
  serverOffset = new Date(list.now).getTime() - Date.now();
  const months = new Map();
  for (const q of list.quizzes) {
    const k = q.date.slice(0, 7);
    if (!months.has(k)) months.set(k, []);
    months.get(k).push(q);
  }
  const item = (q) => {
    const a = q.attempt;
    const onTime = new Date(q.on_time_until).getTime() > nowServer();
    let chip, href = `#/jouer/${q.id}`;
    if (a?.finished) {
      chip = `<span class="chip ${a.is_late ? 'late' : 'done'}">${a.is_late ? 'Rattrapé ' : ''}${a.correct}/10</span>
              <span class="pts">${fmtNum(a.score)}</span>`;
      href = `#/correction/${q.id}`;
    } else if (a) chip = '<span class="chip todo">En cours</span>';
    else chip = `<span class="chip ${onTime ? 'todo' : ''}">${onTime ? 'À jouer' : 'À rattraper'}</span>`;
    const d = parseDay(q.date);
    return `<li><a class="item" href="${href}">
      <span class="day-num"><b>${d.getDate()}</b><span>${plain(d.toLocaleDateString('fr-FR', { weekday: 'short' }))}</span></span>
      <span class="who">${q.players} joueur${q.players > 1 ? 's' : ''}</span>
      ${chip}</a></li>`;
  };
  render(`
    <div class="page-head"><div><h1>Archives</h1>
      <p class="muted">Rejoue les soirs que tu as manqués. Un rattrapage rapporte la moitié des points au classement général, et rien au classement du jour.</p></div></div>
    ${list.quizzes.length ? [...months].map(([k, qs]) => `
      <h2 class="month">${esc(plain(parseDay(k + '-01').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })))}</h2>
      <ul class="list panel panel-tight">${qs.map(item).join('')}</ul>`).join('')
      : '<div class="panel empty">Le premier quiz arrive ce soir à 19h.</div>'}`, { tab: 'archives' });
}

// ---------------------------------------------------------------------
// Classement
// ---------------------------------------------------------------------
async function viewBoard(alive) {
  let period = store('qds-board') || 'day';
  render(`
    <div class="page-head"><div><h1>Classement</h1></div></div>
    <div class="tabs" role="tablist">
      <button role="tab" data-p="day">Ce soir</button>
      <button role="tab" data-p="week">Semaine</button>
      <button role="tab" data-p="all">Général</button>
    </div>
    <p class="muted small" id="board-sub" style="margin:0 0 12px"></p>
    <div id="board">${spinner}</div>`, { tab: 'classement' });
  const tabs = [...document.querySelectorAll('.tabs button')];
  const load = async () => {
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.p === period)));
    document.getElementById('board').innerHTML = spinner;
    const b = await rpc('leaderboard', { p_period: period });
    if (!alive()) return;
    const sub = period === 'day'
      ? (b.date ? `Quiz du ${fmtDay(b.date)}. Seules les parties jouées dans les 24 h comptent.` : '')
      : period === 'week'
        ? `Du ${fmtDay(b.start, { weekday: 'long', day: 'numeric' })} au ${fmtDay(b.end, { weekday: 'long', day: 'numeric', month: 'long' })}.`
        : 'Tous les quiz depuis le début. Les rattrapages comptent pour moitié.';
    document.getElementById('board-sub').textContent = sub;
    document.getElementById('board').innerHTML = b.rows.length
      ? `<ol class="list panel panel-tight">${b.rows.map(rowHtml).join('')}</ol>`
      : `<div class="panel empty stack"><p>Personne n'est encore classé ici.</p><a class="btn btn-lamp" href="#/">Jouer</a></div>`;
  };
  tabs.forEach((t) => t.addEventListener('click', () => { period = t.dataset.p; store('qds-board', period); load().catch((e) => toast(e.message)); }));
  await load();
}

// ---------------------------------------------------------------------
// Profil
// ---------------------------------------------------------------------
async function viewProfile(alive) {
  const s = await rpc('my_stats');
  if (!alive()) return;
  const acc = s.answers ? Math.round((100 * s.correct) / s.answers) : 0;
  const theme = document.documentElement.dataset.theme;
  render(`
    <div class="stack-lg">
      <div class="page-head"><div><h1>${esc(me.pseudo)}</h1>
        <p class="muted">Membre depuis ${esc(plain(new Date(me.created_at).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })))}</p></div></div>
      <div class="stats">
        <div class="stat hot"><b>${s.streak}</b><span>série actuelle</span></div>
        <div class="stat"><b>${s.best_streak}</b><span>meilleure série</span></div>
        <div class="stat"><b>${s.played}</b><span>quiz joués</span></div>
        <div class="stat"><b>${acc}%</b><span>de réussite</span></div>
        <div class="stat"><b>${s.perfect}</b><span>sans faute</span></div>
        <div class="stat"><b>${fmtNum(s.best_score)}</b><span>meilleur score</span></div>
      </div>
      <section class="panel stack">
        <h2>Par thème</h2>
        ${s.themes.length ? `<div class="bars">${s.themes.map((t) => {
          const p = Math.round((100 * t.correct) / t.total);
          return `<div class="bar-row"><span>${esc(t.theme)}</span><span class="muted">${t.correct}/${t.total}</span>
            <div class="track"><div class="fill" style="width:${p}%"></div></div></div>`;
        }).join('')}</div>` : '<p class="muted">Tes forces et faiblesses apparaîtront après ton premier quiz.</p>'}
      </section>
      <section class="panel stack">
        <h2>Pseudo</h2>
        <form id="pseudo" class="row">
          <input class="input" name="pseudo" value="${esc(me.pseudo)}" minlength="3" maxlength="20" required>
          <button class="btn" type="submit">Enregistrer</button>
        </form>
      </section>
      <section class="panel row between">
        <h2>Apparence</h2>
        <div class="seg" role="group" aria-label="Thème">
          <button data-t="dark" aria-pressed="${theme !== 'light'}">Sombre</button>
          <button data-t="light" aria-pressed="${theme === 'light'}">Clair</button>
        </div>
      </section>
      <div class="stack">
        <a class="btn btn-block" href="#/didacticiel">Revoir le didacticiel</a>
        ${me.is_admin ? '<a class="btn btn-block" href="#/admin">Administration</a>' : ''}
        <button class="btn btn-ghost btn-block" id="out">Se déconnecter</button>
        <p class="small" style="text-align:center"><a class="link" href="confidentialite.html">Règles de confidentialité</a></p>
      </div>
    </div>`, { tab: 'profil' });
  bindLogout();
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    setTheme(b.dataset.t);
    document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  document.getElementById('pseudo').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      me = await rpc('set_pseudo', { p_pseudo: e.target.pseudo.value });
      document.querySelector('h1').textContent = me.pseudo;
      toast('Pseudo enregistré');
    } catch (err) { toast(err.message); }
  });
}


// ---------------------------------------------------------------------
// Didacticiel (affiché à la première connexion, puis depuis le profil)
// ---------------------------------------------------------------------
const TUTO = [
  {
    title: 'Un quiz chaque soir à 19h',
    text: "Dix questions de culture générale t'attendent tous les soirs : maths du quotidien, sciences, histoire, géographie, arts, cinéma, sport, astronomie, cuisine, nature et technologies. Elles sont nouvelles chaque jour.",
    visual: `<div class="sky night tuto-sky"><div class="stars"></div><div class="sky-content"><div class="clock">19:00</div></div></div>`,
  },
  {
    title: '20 secondes par question',
    text: "Une bonne réponse rapporte 100 points, plus un bonus de rapidité qui peut aller jusqu'à 100 points. Le chrono écoulé, tu peux encore répondre : une bonne réponse rapporte alors 100 points, sans bonus.",
    visual: `<div class="tuto-row"><div class="timer"><svg viewBox="0 0 52 52"><circle class="track" cx="26" cy="26" r="22"/><circle class="bar" cx="26" cy="26" r="22" stroke-dasharray="138.2" stroke-dashoffset="45"/></svg><b>14</b></div>
      <div class="tuto-points"><b>+173</b><span>100 points + 73 de bonus</span></div></div>`,
  },
  {
    title: 'Ta première réponse est la bonne',
    text: "Dès que tu touches une réponse, elle est validée : impossible de changer d'avis. Le chrono continue même si tu quittes ou recharges la page, alors lance-toi quand tu as quelques minutes devant toi.",
    visual: `<div class="choices tuto-choices"><div class="choice right"><span class="key">B</span><span>115,20 €</span></div><div class="choice dim"><span class="key">C</span><span>124 €</span></div></div>`,
  },
  {
    title: "24 heures pour jouer",
    text: "Le quiz de 19h compte pour le classement du soir jusqu'au lendemain 19h. Pas dispo ce soir ? Tu peux encore le faire demain dans la journée.",
    visual: `<div class="tuto-row"><span class="chip todo">À jouer</span><span class="muted small">jusqu'à demain 19h</span></div>`,
  },
  {
    title: 'Rattrape les soirs manqués',
    text: "Dans Archives, tu retrouves tous les anciens quiz. Un rattrapage ne compte pas pour le classement du soir, et compte pour moitié au classement général.",
    visual: `<div class="tuto-row"><span class="chip">À rattraper</span><span class="chip late">Rattrapé 8/10</span><span class="chip done">9/10</span></div>`,
  },
  {
    title: 'Classements et série',
    text: "Compare-toi aux autres sur la soirée, la semaine (du lundi au dimanche) et depuis le début. Joue chaque soir pour faire grimper ta série 🔥.",
    visual: `<ol class="list panel panel-tight tuto-list"><li><span class="rank r1">1</span><span class="who">Toi ?</span><span class="pts">1 510</span></li><li><span class="rank r2">2</span><span class="who">Un ami</span><span class="pts">1 240</span></li></ol>`,
  },
  {
    title: 'Partage et corrige',
    text: "À la fin, partage ton résultat sur WhatsApp ou Discord sans dévoiler les réponses, et relis la correction. Si une question te semble fausse, utilise « Signaler une erreur ».",
    visual: `<div class="grid-emoji">🟩🟩🟥🟩🟩🟩🟥🟩🟩🟩</div>`,
  },
];

async function viewTutorial(alive) {
  let i = 0;
  const finish = () => { store(`qds-tuto-${me.id}`, 'done'); location.replace('#/'); };
  const show = () => {
    const step = TUTO[i];
    const last = i === TUTO.length - 1;
    render(`
      <div class="tuto">
        <div class="row between">
          <div class="tuto-dots" aria-hidden="true">${TUTO.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('')}</div>
          ${last ? '' : '<button class="link" id="skip">Passer</button>'}
        </div>
        <div class="tuto-visual">${step.visual}</div>
        <div class="stack">
          <p class="muted small">Étape ${i + 1} sur ${TUTO.length}</p>
          <h1>${esc(step.title)}</h1>
          <p>${esc(step.text)}</p>
        </div>
        <div class="row">
          ${i > 0 ? '<button class="btn btn-ghost" id="prev">Retour</button>' : ''}
          <button class="btn btn-lamp" id="next" style="flex:1">${last ? "C'est parti" : 'Suivant'}</button>
        </div>
      </div>`);
    document.getElementById('next').addEventListener('click', () => { if (last) finish(); else { i++; show(); } });
    document.getElementById('prev')?.addEventListener('click', () => { i--; show(); });
    document.getElementById('skip')?.addEventListener('click', finish);
    document.getElementById('next').focus({ preventScroll: true });
  };
  show();
}

// ---------------------------------------------------------------------
// Administration
// ---------------------------------------------------------------------
async function viewAdmin(alive) {
  if (!me.is_admin) { location.replace('#/'); return; }
  const [invites, reports, members] = await Promise.all([rpc('list_invites'), rpc('admin_reports'), rpc('admin_members')]);
  if (!alive()) return;
  const today = parisToday();
  render(`
    <a class="back" href="#/profil">‹ Profil</a>
    <div class="page-head"><div><h1>Administration</h1></div></div>
    <div class="stack-lg">
      <section class="panel stack">
        <h2>Inviter des joueurs</h2>
        <form id="inv" class="row wrap">
          <select class="input" name="uses" style="width:auto"><option value="1">1 personne</option><option value="5">5 personnes</option><option value="20">20 personnes</option></select>
          <select class="input" name="days" style="width:auto"><option value="7">7 jours</option><option value="30" selected>30 jours</option><option value="0">Sans limite</option></select>
          <button class="btn btn-lamp" type="submit">Créer un code</button>
        </form>
        <div id="inv-new"></div>
        ${invites.length ? `<ul class="list">${invites.map((i) => `<li>
          <span class="who"><b>${esc(i.code)}</b><br><span class="muted small">${i.uses}/${i.max_uses} utilisé${i.expires_at ? `, expire le ${esc(plain(new Date(i.expires_at).toLocaleDateString('fr-FR')))}` : ''}</span></span>
          <button class="btn btn-sm" data-copy="${esc(i.code)}">Copier le lien</button>
          <button class="link" data-del="${esc(i.code)}">Supprimer</button></li>`).join('')}</ul>` : ''}
      </section>

      <section class="panel stack">
        <h2>Quiz</h2>
        <div class="row wrap">
          <input class="input" type="date" id="qdate" value="${today}" style="width:auto">
          <button class="btn" id="qshow">Afficher</button>
          <button class="btn btn-lamp" id="qgen">Générer</button>
        </div>
        <p class="muted small">La génération automatique tourne chaque nuit. Ici, tu peux créer les quiz des jours passés (pour remplir les archives) ou préparer jusqu'à 7 jours à l'avance.</p>
        <div id="qbox"></div>
      </section>

      <section class="panel stack">
        <h2>Signalements</h2>
        ${reports.length ? reports.map((r) => `<div class="admin-q">
          <p class="muted small">${esc(r.pseudo)}, quiz du ${esc(fmtShort(r.quiz_date))}</p>
          <p><b>${esc(r.prompt)}</b></p><p style="margin-top:6px">${esc(r.message)}</p>
          <div class="row" style="margin-top:10px"><button class="btn btn-sm" data-open="${esc(r.quiz_date)}">Ouvrir le quiz</button>
          <button class="link" data-resolve="${r.id}">Marquer comme traité</button></div></div>`).join('')
          : '<p class="muted">Aucun signalement en attente.</p>'}
      </section>

      <section class="panel stack">
        <h2>Membres (${members.length})</h2>
        <ul class="list">${members.map((m) => `<li><span class="who">${esc(m.pseudo || '(sans pseudo)')}${m.is_admin ? ' <span class="chip">admin</span>' : ''}</span>
          <span class="muted small">${m.played} quiz</span></li>`).join('')}</ul>
      </section>
    </div>`, { tab: 'profil' });

  const inviteLink = (code) => `${siteUrl()}?invite=${code}`;
  const inviteMsg = (code) => `Je t'invite sur Quiz du Soir, un quiz de culture générale chaque soir à 19h. Connecte-toi avec Google ici : ${inviteLink(code)} (code d'invitation : ${code})`;

  document.getElementById('inv').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const { code } = await rpc('create_invite', { p_max_uses: Number(f.uses.value), p_days: Number(f.days.value) });
      document.getElementById('inv-new').innerHTML = `<div class="admin-q stack">
        <div class="code-big">${esc(code)}</div>
        <p class="small muted">${esc(inviteMsg(code))}</p>
        <button class="btn btn-sm" id="copy-new">Copier le message d'invitation</button></div>`;
      document.getElementById('copy-new').addEventListener('click', () => copyText(inviteMsg(code)));
    } catch (err) { toast(err.message); }
  });
  $view.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(inviteMsg(b.dataset.copy))));
  $view.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Supprimer le code ${b.dataset.del} ?`)) return;
    await rpc('delete_invite', { p_code: b.dataset.del }).catch((e) => toast(e.message));
    route();
  }));
  $view.querySelectorAll('[data-resolve]').forEach((b) => b.addEventListener('click', async () => {
    await rpc('admin_resolve_report', { p_id: Number(b.dataset.resolve) }).catch((e) => toast(e.message));
    b.closest('.admin-q').remove();
  }));
  $view.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
    document.getElementById('qdate').value = b.dataset.open;
    showQuiz();
    document.getElementById('qbox').scrollIntoView({ behavior: 'smooth' });
  }));

  const qbox = document.getElementById('qbox');
  async function showQuiz() {
    const date = document.getElementById('qdate').value;
    qbox.innerHTML = spinner;
    const quiz = await rpc('admin_quiz', { p_date: date }).catch((e) => { toast(e.message); return null; });
    if (!quiz) { qbox.innerHTML = '<p class="muted">Pas encore de quiz pour cette date.</p>'; return; }
    qbox.innerHTML = `<p class="muted small">${quiz.status === 'ready' ? 'Prêt' : 'En cours de génération'}, publié le ${esc(plain(new Date(quiz.publish_at).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })))}, ${quiz.players} partie(s) commencée(s).</p>
      ${quiz.questions.map((q) => `<form class="admin-q" data-q="${q.id}">
        <p class="q-theme">${q.position}. ${esc(q.theme)}</p>
        <textarea class="input" name="prompt">${esc(q.prompt)}</textarea>
        <div class="choices-edit">${q.choices.map((c, i) => `<label>
          <input type="radio" name="ok" value="${i}" ${i === q.correct_index ? 'checked' : ''} aria-label="Bonne réponse">
          <input class="input" name="c${i}" value="${esc(c)}"></label>`).join('')}</div>
        <textarea class="input" name="expl" style="margin-top:8px">${esc(q.explanation)}</textarea>
        <button class="btn btn-sm" type="submit" style="margin-top:8px">Enregistrer la question</button>
      </form>`).join('')}`;
    qbox.querySelectorAll('form[data-q]').forEach((f) => f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await rpc('admin_update_question', {
          p_question_id: Number(f.dataset.q), p_prompt: f.prompt.value,
          p_choices: [0, 1, 2, 3].map((i) => f[`c${i}`].value.trim()),
          p_correct_index: Number(f.ok.value), p_explanation: f.expl.value,
        });
        toast('Question enregistrée');
      } catch (err) { toast(err.message); }
    }));
  }
  document.getElementById('qshow').addEventListener('click', showQuiz);
  document.getElementById('qgen').addEventListener('click', async (e) => {
    const date = document.getElementById('qdate').value;
    const existing = await rpc('admin_quiz', { p_date: date }).catch(() => null);
    if (existing && !confirm('Un quiz existe déjà pour cette date. Le remplacer par un nouveau ?')) return;
    e.target.disabled = true;
    qbox.innerHTML = `${spinner}<p class="muted" style="text-align:center">Gemini prépare et vérifie les questions (30 s à 1 min)…</p>`;
    const { data, error } = await sb.functions.invoke('generate-quiz', { body: { date, force: !!existing } });
    e.target.disabled = false;
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch { /* rien */ }
      qbox.innerHTML = `<p class="error">${esc(msg)}</p>`;
      return;
    }
    toast(data.status === 'created' ? 'Quiz généré' : 'Ce quiz existe déjà');
    showQuiz();
  });
}

// ---------------------------------------------------------------------
boot().catch((e) => render(`<div class="empty"><p class="error">${esc(e.message)}</p></div>`));
