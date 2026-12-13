// =====================================================================
// Quiz du Soir — application (HTML/CSS/JS sans framework)
// Connexion, routeur, accueil, quiz du jour, archives, classements,
// profil, didacticiel et administration. Les modes de jeu sont dans modes.js.
// =====================================================================
import {
  sb, $view, state, THEMES, SLOT, esc, plain, fmtNum, nowServer, siteUrl, store, parseDay, fmtDay,
  fmtShort, parisToday, parisHour, countdown, durationText, rpc, toast, copyText, shareText, onLeave,
  spinner, render, setTheme, timerHtml, runTimer,
} from './core.js?v=6';
import { viewModes, viewRun, viewDuelPicker, MODES, modeBoardHtml } from './modes.js?v=6';
import { viewTower, viewTowerPlay, towerBoardHtml, towerIcon } from './tower.js?v=6';
import { initInstall, installCardHtml, bindInstall } from './install.js?v=6';
import { pushInviteHtml, bindPushInvite, pushSettingsHtml, bindPushSettings, syncPush } from './push.js?v=6';
import { QUESTION_SECONDS } from './config.js';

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
    state.me = await rpc('me');
  } catch (e) {
    render(`<div class="welcome"><p class="error">${esc(e.message)}</p>
      <button class="btn" id="out">Se déconnecter</button></div>`);
    return bindLogout();
  }
  if (!state.me) {
    // Session d'un compte qui n'existe plus (supprimé ou base réinitialisée) : on repart de zéro.
    await sb.auth.signOut().catch(() => {});
    viewLogin();
    return toast('Ta session a expiré, reconnecte-toi');
  }
  if (!state.me.is_member || !state.me.pseudo) return viewOnboarding();
  syncPush();
  route();
}

function bindLogout() {
  document.getElementById('out')?.addEventListener('click', async () => {
    await sb.auth.signOut();
    state.me = null;
    location.hash = '#/';
    viewLogin();
  });
}

sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') { state.me = null; viewLogin(); }
});

const googleIcon = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

function viewLogin() {
  render(`
    <div class="welcome">
      <section class="sky night">
        <div class="stars"></div>
        <div class="sky-content">
          <h1 class="sky-title">Quiz du Soir</h1>
          <p>Deux quiz de culture générale par jour, à 9h et à 19h, et des modes de jeu à défier entre amis. Sur invitation.</p>
        </div>
      </section>
      <div class="stack">
        <button class="btn btn-block google-btn" id="google">${googleIcon} Continuer avec Google</button>
        <p class="muted small" style="text-align:center">Il te faudra un code d'invitation pour ta première connexion.</p>
        <p class="small" style="text-align:center"><a class="link" href="confidentialite.html">Règles de confidentialité</a></p>
      </div>
    </div>`);
  document.getElementById('google').addEventListener('click', async () => {
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: siteUrl() } });
    if (error) toast(error.message);
  });
}

function viewOnboarding() {
  const needCode = !state.me.is_member;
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
      state.me = needCode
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
  [/^#\/modes$/, viewModes, 'modes'],
  [/^#\/duel$/, viewDuelPicker, 'modes'],
  [/^#\/tour$/, viewTower, 'modes'],
  [/^#\/tour\/jeu$/, viewTowerPlay, null],
  [/^#\/jeu\/([a-z_]+)(?:\/(.+))?$/, viewRun, null],
  [/^#\/profil$/, viewProfile, 'profil'],
  [/^#\/admin$/, viewAdmin, 'profil'],
  [/^#\/didacticiel$/, viewTutorial, null],
];

export async function route() {
  state.cleanups.forEach((f) => { try { f(); } catch { /* rien */ } });
  state.cleanups = [];
  const me = state.me;
  if (!me || !me.is_member || !me.pseudo) return;
  // Le didacticiel est mémorisé dans le compte : vu sur le téléphone, il ne revient pas sur le PC.
  if (!me.tutorial_done && location.hash !== '#/didacticiel') {
    location.replace('#/didacticiel');
    return;
  }
  const token = ++state.routeToken;
  const alive = () => token === state.routeToken;
  const hash = location.hash || '#/';
  const match = routes.find(([re]) => re.test(hash)) || routes[0];
  const args = (hash.match(match[0])?.slice(1) ?? []).map((a) => (a === undefined ? a : decodeURIComponent(a)));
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
function quizStatus(q) {
  const a = q?.attempt;
  if (!q) return null;
  if (a?.finished) return { cls: a.is_late ? 'late' : 'done', label: `${a.correct}/${q.total}`, href: `#/correction/${q.id}`, pts: a.score };
  if (a) return { cls: 'todo', label: 'En cours', href: `#/jouer/${q.id}` };
  const onTime = new Date(q.on_time_until).getTime() > nowServer();
  return { cls: onTime ? 'todo' : '', label: onTime ? 'À jouer' : 'À rattraper', href: `#/jouer/${q.id}` };
}

async function viewHome(alive) {
  const [list, stats, board, modes, pushCard] = await Promise.all([
    rpc('list_quizzes'), rpc('my_stats'),
    rpc('leaderboard', { p_period: 'day' }).catch(() => null),
    rpc('my_modes').catch(() => null),
    pushInviteHtml().catch(() => ''),
  ]);
  if (!alive()) return;
  state.serverOffset = new Date(list.now).getTime() - Date.now();
  const me = state.me;
  const today = list.today;
  const nextAt = new Date(list.next_publish).getTime();
  const isSunday = parseDay(today).getDay() === 0;

  const open = list.quizzes.filter((q) => new Date(q.on_time_until).getTime() > nowServer() && !q.attempt?.finished);
  const heroQuiz = open[0];

  let hero;
  if (heroQuiz) {
    const s = SLOT[heroQuiz.slot];
    const sub = heroQuiz.slot === 'defi'
      ? '20 questions difficiles, points doublés. Il compte pour le classement jusqu\'à demain 10h.'
      : heroQuiz.date === today
        ? `${heroQuiz.total} questions, 20 secondes chacune. Plus tu réponds vite, plus tu marques de points.`
        : `Celui d'hier compte encore pour le classement jusqu'à ${s.hour}.`;
    hero = `
      <section class="sky night">
        <div class="stars"></div>
        <div class="sky-content">
          <p style="margin:0 0 6px">${esc(s.name)}${heroQuiz.date === today ? '' : " d'hier"}</p>
          <h1 class="sky-title">${heroQuiz.attempt ? 'Ta partie t\'attend' : 'C\'est ouvert'}</h1>
          <p>${sub}</p>
          <a class="btn btn-lamp btn-block" href="#/jouer/${heroQuiz.id}">${heroQuiz.attempt ? 'Reprendre' : 'Jouer'}</a>
        </div>
      </section>`;
  } else {
    hero = `
      <section class="sky" id="sky">
        <div class="sky-content">
          <p style="margin:0 0 6px">${esc(SLOT[list.next_slot]?.name ?? 'Prochain quiz')} dans</p>
          <div class="clock" id="clock">${countdown(nextAt - nowServer())}</div>
          <p>En attendant, entraîne-toi dans les modes de jeu.</p>
          <a class="btn btn-ghost" href="#/modes">Voir les modes</a>
        </div>
      </section>`;
  }

  // Les quiz de la journée
  const slots = isSunday ? ['matin', 'defi', 'soir'] : ['matin', 'soir'];
  const dayRows = slots.map((slot) => {
    const q = list.quizzes.find((x) => x.date === today && x.slot === slot);
    const st = quizStatus(q);
    const right = st
      ? `<span class="chip ${st.cls}">${esc(st.label)}</span>${st.pts != null ? `<span class="pts">${fmtNum(st.pts)}</span>` : ''}`
      : `<span class="chip">à ${SLOT[slot].hour}</span>`;
    const inner = `<span class="slot-dot slot-${slot}" aria-hidden="true"></span>
      <span class="who">${esc(SLOT[slot].name)}${q ? `<br><span class="muted small">${q.players} joueur${q.players > 1 ? 's' : ''}</span>` : ''}</span>${right}`;
    return st ? `<li><a class="item" href="${st.href}">${inner}</a></li>` : `<li>${inner}</li>`;
  }).join('');

  const duelsToPlay = (modes?.duels ?? []).filter((d) => !d.me);
  const toCatchUp = list.quizzes.filter((q) => !q.attempt?.finished && new Date(q.on_time_until).getTime() <= nowServer()).length;
  const top = (board?.rows ?? []).slice(0, 5);

  render(`
    <div class="stack-lg">
      <div class="page-head"><div><h1>${parisHour() < 18 ? 'Bonjour' : 'Bonsoir'} ${esc(me.pseudo)}</h1></div></div>
      ${hero}
      ${pushCard}
      ${installCardHtml(false)}
      <section class="stack">
        <h2>Aujourd'hui</h2>
        <ul class="list panel panel-tight">${dayRows}</ul>
      </section>
      ${duelsToPlay.map((d) => `<a class="panel row between duel-call" href="#/jeu/duel/${d.id}" style="text-decoration:none">
          <span><b>${esc(d.other)} te défie en duel</b><br><span class="muted small">10 questions, mêmes règles que le quiz du jour.</span></span>
          <span class="chip todo">Relever</span></a>`).join('')}
      <div class="stats">
        <div class="stat hot"><b>${stats.streak}</b><span>jours d'affilée</span></div>
        <div class="stat"><b>${stats.best_streak}</b><span>meilleure série</span></div>
        <div class="stat"><b>${stats.played}</b><span>quiz joués</span></div>
      </div>
      ${toCatchUp ? `<a class="panel row between" href="#/archives" style="text-decoration:none">
          <span><b>${toCatchUp} quiz à rattraper</b><br><span class="muted small">Ils comptent à 50 % au classement général.</span></span>
          <span class="chip todo">Voir</span></a>` : ''}
      <section class="stack">
        <div class="row between">
          <h2>${board?.date ? `Journée du ${fmtDay(board.date, { day: 'numeric', month: 'long' })}` : 'Classement de la journée'}</h2>
          <a class="link" href="#/classement">Tout voir</a>
        </div>
        ${top.length ? `<ol class="list panel panel-tight">${top.map((r) => rowHtml(r)).join('')}</ol>`
          : `<div class="panel empty">Personne n'a encore joué aujourd'hui.</div>`}
      </section>
    </div>`, { tab: 'home' });

  bindInstall();
  bindPushInvite();
  const sky = document.getElementById('sky');
  const clock = document.getElementById('clock');
  const tick = () => {
    const left = nextAt - nowServer();
    if (left <= 0) { route(); return; }
    if (clock) clock.textContent = countdown(left);
    if (sky) sky.style.setProperty('--sun', String(1 - Math.min(left, 8 * 3600e3) / (8 * 3600e3)));
  };
  tick();
  const iv = setInterval(tick, 1000);
  onLeave(() => clearInterval(iv));
}

export function rowHtml(r, { detail = 'auto' } = {}) {
  const rk = r.rank <= 3 ? ` r${r.rank}` : '';
  const sub = detail === 'none' ? ''
    : r.total ? `<span class="muted small">${r.correct}/${r.total}</span>`
      : r.played > 1 ? `<span class="muted small">${r.played} parties</span>` : '';
  return `<li class="${r.is_me ? 'me' : ''}">
    <span class="rank${rk}">${r.rank}</span>
    <span class="who">${esc(r.pseudo)}${r.is_me ? ' <span class="muted small">(toi)</span>' : ''}</span>
    ${sub}<span class="pts">${fmtNum(r.score)}</span>
  </li>`;
}

function shareMessage(review) {
  const grid = review.questions.map((q) => (q.is_correct ? '🟩' : '🟥')).join('');
  const late = review.is_late ? ' (rattrapage)' : '';
  return `${SLOT[review.slot]?.name ?? 'Quiz du Soir'} du ${fmtShort(review.date)}${late}\n` +
    `${review.correct}/${review.questions.length} bonnes réponses, ${fmtNum(review.score)} points\n` +
    `${grid}\n${siteUrl()}`;
}

// ---------------------------------------------------------------------
// Quiz du jour
// ---------------------------------------------------------------------
async function viewPlay(alive, quizId) {
  const st = await rpc('start_attempt', { p_quiz_id: Number(quizId) });
  if (!alive()) return;
  if (st.finished) { location.replace(`#/correction/${quizId}`); return; }

  const marks = Array.from({ length: st.total }, (_, i) => (i < st.answered ? 'done' : ''));
  let score = st.score;
  let keyHandler = null;
  onLeave(() => keyHandler && document.removeEventListener('keydown', keyHandler));
  const progressHtml = (current) => marks.map((m, i) => `<i class="${m || (i === current ? 'now' : '')}"></i>`).join('');

  async function next() {
    const q = await rpc('next_question', { p_attempt_id: st.attempt_id });
    if (!alive()) return;
    if (q.done) return showEnd();
    showQuestion(q);
  }

  function showQuestion(q) {
    const idx = q.position - 1;
    render(`
      <div class="play-top">
        <a class="link" href="#/" aria-label="Quitter le quiz">Quitter</a>
        <div class="progress" aria-hidden="true">${progressHtml(idx)}</div>
        <span class="score-pill" aria-label="Score">${fmtNum(score)} pts</span>
      </div>
      ${st.slot === 'defi' ? '<p class="late-note" style="margin:-6px 0 14px">Grand défi du dimanche : points doublés.</p>' : ''}
      ${st.is_late ? '<p class="late-note" style="margin:-6px 0 14px">Rattrapage : ce quiz ne compte pas pour le classement du jour, et à 50 % au classement général.</p>' : ''}
      <article class="q-card">
        <div class="q-head">
          <span class="q-theme">${esc(q.theme)} · ${q.position}/${q.total}</span>
          ${timerHtml(QUESTION_SECONDS)}
        </div>
        <h2 class="q-text">${esc(q.prompt)}</h2>
        <div class="choices" id="choices">
          ${q.choices.map((c, i) => `<button class="choice" data-i="${i}">
            <span class="key">${'ABCD'[i]}</span><span>${esc(c)}</span></button>`).join('')}
        </div>
        <p class="late-note" id="overtime" hidden>Temps écoulé : une bonne réponse rapporte encore ${st.slot === 'defi' ? 200 : 100} points, sans bonus.</p>
        <div id="verdict"></div>
      </article>`);

    const stopTimer = runTimer(document.getElementById('timer'), QUESTION_SECONDS, q.elapsed_ms, () => {
      document.getElementById('overtime').hidden = false;
    });
    const buttons = [...document.querySelectorAll('.choice')];
    let sent = false;
    const pick = async (i) => {
      if (sent) return;
      sent = true;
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
        return;
      }
      stopTimer();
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
          ${r.correct ? `<p class="muted small">${r.base} points${r.bonus ? ` + ${r.bonus} de bonus rapidité` : ''}, en ${String(r.elapsed).replace('.', ',')} s</p>` : ''}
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
    if (keyHandler) document.removeEventListener('keydown', keyHandler);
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
    const ratio = review.correct / total;
    const msg = review.correct === total ? 'Sans faute !' : ratio >= 0.8 ? 'Très belle partie.'
      : ratio >= 0.5 ? 'Pas mal du tout.' : 'La prochaine sera meilleure.';
    render(`
      <div class="result stack-lg" style="padding-top:20px">
        <div class="stack">
          <p class="muted">${esc(SLOT[review.slot]?.name ?? '')}, ${esc(fmtDay(review.date))}</p>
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
        <p class="muted">${esc(SLOT[review.slot]?.name ?? '')}, ${esc(fmtDay(review.date))}${review.score != null ? `. ${fmtNum(review.score)} points, ${review.correct}/${review.questions.length}` : ''}</p>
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
  state.serverOffset = new Date(list.now).getTime() - Date.now();
  const months = new Map();
  for (const q of list.quizzes) {
    const k = q.date.slice(0, 7);
    if (!months.has(k)) months.set(k, []);
    months.get(k).push(q);
  }
  const item = (q) => {
    const st = quizStatus(q);
    const d = parseDay(q.date);
    return `<li><a class="item" href="${st.href}">
      <span class="day-num"><b>${d.getDate()}</b><span>${plain(d.toLocaleDateString('fr-FR', { weekday: 'short' }))}</span></span>
      <span class="who"><span class="slot-dot slot-${q.slot}" aria-hidden="true"></span>${esc(SLOT[q.slot].short)}
        <br><span class="muted small">${q.players} joueur${q.players > 1 ? 's' : ''}</span></span>
      <span class="chip ${st.cls}">${st.cls === 'late' ? 'Rattrapé ' : ''}${esc(st.label)}</span>
      ${st.pts != null ? `<span class="pts">${fmtNum(st.pts)}</span>` : ''}</a></li>`;
  };
  render(`
    <div class="page-head"><div><h1>Archives</h1>
      <p class="muted">Rejoue les quiz que tu as manqués. Un rattrapage rapporte la moitié des points au classement général, et rien au classement du jour.</p></div></div>
    ${list.quizzes.length ? [...months].map(([k, qs]) => `
      <h2 class="month">${esc(plain(parseDay(k + '-01').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })))}</h2>
      <ul class="list panel panel-tight">${qs.map(item).join('')}</ul>`).join('')
      : '<div class="panel empty">Le premier quiz arrive bientôt.</div>'}`, { tab: 'archives' });
}

// ---------------------------------------------------------------------
// Classement
// ---------------------------------------------------------------------
const BOARD_MODES = ['tour', 'survie', 'clm', 'vf', 'juste_nombre', 'chrono'];

async function viewBoard(alive) {
  let family = store('qds-board-family') || 'quiz';
  let period = store('qds-board') || 'day';
  let mode = store('qds-board-mode') || 'tour';
  let mperiod = store('qds-board-mperiod') || 'week';

  render(`
    <div class="page-head"><div><h1>Classement</h1></div></div>
    <div class="seg seg-wide" role="group" aria-label="Type de classement">
      <button data-f="quiz">Quiz du jour</button><button data-f="modes">Modes de jeu</button>
    </div>
    <div id="board-ctrl" style="margin-top:14px"></div>
    <p class="muted small" id="board-sub" style="margin:0 0 12px"></p>
    <div id="board">${spinner}</div>`, { tab: 'classement' });

  const ctrl = document.getElementById('board-ctrl');
  const famBtns = [...document.querySelectorAll('[data-f]')];

  const drawCtrl = () => {
    famBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.f === family)));
    if (family === 'quiz') {
      const tabs = [['matin', 'Matin'], ['soir', 'Soir'], ['day', 'Journée'], ['defi', 'Défi'], ['week', 'Semaine'], ['all', 'Général']];
      ctrl.innerHTML = `<div class="tabs tabs-scroll" role="tablist">${tabs.map(([k, l]) =>
        `<button role="tab" data-p="${k}" aria-selected="${k === period}">${l}</button>`).join('')}</div>`;
    } else {
      ctrl.innerHTML = `<div class="chips" role="group" aria-label="Mode">${BOARD_MODES.map((m) =>
        `<button class="chip-btn" data-m="${m}" aria-pressed="${m === mode}">${esc(m === 'tour' ? 'Tour des défis' : MODES[m].name)}</button>`).join('')}</div>
        ${mode === 'tour' ? '' : `<div class="tabs" role="tablist" style="margin-top:10px">
          <button role="tab" data-mp="week" aria-selected="${mperiod === 'week'}">Semaine</button>
          <button role="tab" data-mp="all" aria-selected="${mperiod === 'all'}">Record absolu</button></div>`}`;
    }
    ctrl.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { period = b.dataset.p; store('qds-board', period); load(); }));
    ctrl.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.m; store('qds-board-mode', mode); load(); }));
    ctrl.querySelectorAll('[data-mp]').forEach((b) => b.addEventListener('click', () => { mperiod = b.dataset.mp; store('qds-board-mperiod', mperiod); load(); }));
  };

  const load = async () => {
    drawCtrl();
    const box = document.getElementById('board');
    const sub = document.getElementById('board-sub');
    box.innerHTML = spinner;
    try {
      if (family === 'quiz') {
        const isSlot = ['matin', 'soir', 'defi'].includes(period);
        const b = await rpc('leaderboard', isSlot ? { p_period: 'quiz', p_slot: period } : { p_period: period });
        if (!alive()) return;
        sub.textContent = isSlot
          ? (b.date ? `${SLOT[b.slot].name} du ${fmtDay(b.date)}. Seules les parties jouées dans les 24 h comptent.` : `Pas encore de ${SLOT[period].name.toLowerCase()}.`)
          : period === 'day' ? (b.date ? `Matin et soir du ${fmtDay(b.date)} additionnés.` : '')
            : period === 'week' ? `Du ${fmtDay(b.start, { weekday: 'long', day: 'numeric' })} au ${fmtDay(b.end, { weekday: 'long', day: 'numeric', month: 'long' })}, défi compris.`
              : 'Tous les quiz depuis le début. Les rattrapages comptent pour moitié.';
        box.innerHTML = b.rows.length ? `<ol class="list panel panel-tight">${b.rows.map((r) => rowHtml(r)).join('')}</ol>`
          : `<div class="panel empty stack"><p>Personne n'est encore classé ici.</p><a class="btn btn-lamp" href="#/">Jouer</a></div>`;
      } else {
        if (mode === 'tour') {
          const t = await rpc('tower_info');
          if (!alive()) return;
          sub.textContent = 'Étage le plus haut atteint cette saison. À égalité, le premier arrivé passe devant.';
          box.innerHTML = towerBoardHtml(t.board);
          return;
        }
        const b = await rpc('mode_board', { p_mode: mode, p_period: mperiod });
        if (!alive()) return;
        sub.textContent = `${MODES[mode].name} : meilleure partie de chacun ${mperiod === 'week' ? 'cette semaine' : 'depuis le début'} (${MODES[mode].unit}).`;
        box.innerHTML = modeBoardHtml(b.rows, mode);
      }
    } catch (e) { box.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  };
  famBtns.forEach((b) => b.addEventListener('click', () => { family = b.dataset.f; store('qds-board-family', family); load(); }));
  await load();
}

// ---------------------------------------------------------------------
// Profil
// ---------------------------------------------------------------------
async function viewProfile(alive) {
  const [s, pushHtml] = await Promise.all([rpc('my_stats'), pushSettingsHtml().catch(() => '')]);
  if (!alive()) return;
  const me = state.me;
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
      ${pushHtml}
      ${installCardHtml(true)}
      <div class="stack">
        <a class="btn btn-block" href="#/didacticiel">Revoir le didacticiel</a>
        ${me.is_admin ? '<a class="btn btn-block" href="#/admin">Administration</a>' : ''}
        <button class="btn btn-ghost btn-block" id="out">Se déconnecter</button>
        <p class="small" style="text-align:center"><a class="link" href="confidentialite.html">Règles de confidentialité</a></p>
      </div>
    </div>`, { tab: 'profil' });
  bindLogout();
  bindInstall();
  bindPushSettings(() => route());
  document.querySelectorAll('.seg button[data-t]').forEach((b) => b.addEventListener('click', () => {
    setTheme(b.dataset.t);
    document.querySelectorAll('.seg button[data-t]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  document.getElementById('pseudo').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state.me = await rpc('set_pseudo', { p_pseudo: e.target.pseudo.value });
      document.querySelector('h1').textContent = state.me.pseudo;
      toast('Pseudo enregistré');
    } catch (err) { toast(err.message); }
  });
}

// ---------------------------------------------------------------------
// Didacticiel (affiché à la première connexion, puis depuis le profil)
// ---------------------------------------------------------------------
const TUTO = [
  {
    title: 'Deux quiz par jour',
    text: "Un quiz t'attend à 9h et un autre à 19h : dix questions de culture générale sur quinze thèmes, des maths du quotidien à la mythologie en passant par le cinéma et les jeux vidéo. Elles sont nouvelles à chaque fois.",
    visual: `<div class="tuto-row"><span class="clock-mini">9:00</span><span class="clock-mini">19:00</span></div>`,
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
    title: '24 heures pour jouer',
    text: "Chaque quiz compte pour le classement pendant 24 heures. Le quiz de 9h compte jusqu'au lendemain 9h, celui de 19h jusqu'au lendemain 19h. Ensuite, tu peux encore le rattraper dans les Archives : il ne compte plus pour le classement du jour, et compte pour moitié au classement général.",
    visual: `<div class="tuto-row"><span class="chip todo">À jouer</span><span class="chip">À rattraper</span><span class="chip late">Rattrapé 8/10</span></div>`,
  },
  {
    title: 'Le grand défi du dimanche',
    text: "Chaque dimanche à 10h, un quiz spécial de 20 questions plus difficiles. Les points sont doublés.",
    visual: `<div class="tuto-row"><span class="slot-dot slot-defi" style="width:18px;height:18px"></span><b class="tuto-big">×2</b></div>`,
  },
  {
    title: 'Des modes de jeu à la demande',
    text: "Dans l'onglet Modes : grimpe la Tour des défis, défie un ami en duel, tiens le plus longtemps possible en Survie, enchaîne les réponses en Contre-la-montre, ou essaie le Vrai ou faux éclair, le Juste nombre et la Chronologie. L'Entraînement te laisse réviser un thème, sans classement.",
    visual: `<div class="tuto-row tuto-modes">${['survie', 'clm', 'vf', 'juste_nombre', 'chrono', 'duel'].map((m) => `<span class="mode-ico mode-${m}">${MODES[m].icon}</span>`).join('')}</div>`,
  },
  {
    title: 'La Tour des défis',
    text: "Une tour sans fin, la même pour tous, renouvelée chaque mois. Chaque étage est une question, de plus en plus difficile. Tu as 3 vies, 4 jokers façon « Qui veut gagner des millions » et un pouvoir à choisir tous les 5 étages. Tous les 10 étages, un palier : ta prochaine ascension repartira de là.",
    visual: `<div class="tuto-row"><span class="mode-ico mode-ico-lg mode-tour">${towerIcon}</span><div class="tuto-points"><b style="color:var(--lamp-text)">Étage 37</b><span>ton record de la saison</span></div></div>`,
  },
  {
    title: 'Classements et série',
    text: "Compare-toi sur chaque quiz, sur la journée (matin et soir additionnés), sur la semaine et depuis le début. Les modes ont leurs propres records. Joue au moins un quiz par jour pour faire grimper ta série 🔥.",
    visual: `<ol class="list panel panel-tight tuto-list"><li><span class="rank r1">1</span><span class="who">Toi ?</span><span class="pts">1 510</span></li><li><span class="rank r2">2</span><span class="who">Un ami</span><span class="pts">1 240</span></li></ol>`,
  },
  {
    title: 'Partage et corrige',
    text: "À la fin d'un quiz, partage ton résultat sur WhatsApp ou Discord sans dévoiler les réponses, et relis la correction. Si une question te semble fausse, utilise « Signaler une erreur ».",
    visual: `<div class="grid-emoji">🟩🟩🟥🟩🟩🟩🟥🟩🟩🟩</div>`,
  },
];

async function viewTutorial() {
  let i = 0;
  const finish = async () => {
    state.me.tutorial_done = true;
    rpc('mark_tutorial_done').catch(() => {});
    location.replace('#/');
  };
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
  if (!state.me.is_admin) { location.replace('#/'); return; }
  const [invites, reports, members, bank] = await Promise.all([
    rpc('list_invites'), rpc('admin_reports'), rpc('admin_members'), rpc('admin_bank'),
  ]);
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
        <h2>Annoncer une nouveauté</h2>
        <p class="muted small">Envoie une notification à tous les joueurs qui ont activé les notifications « Nouveautés ».</p>
        <form id="news" class="stack">
          <input class="input" name="title" maxlength="80" placeholder="Titre, par exemple : Nouveau mode, la Tour des défis" required>
          <textarea class="input" name="body" maxlength="240" placeholder="Le message (240 caractères maximum)" required></textarea>
          <button class="btn btn-lamp" type="submit">Envoyer l'annonce</button>
        </form>
      </section>

      <section class="panel stack">
        <h2>Quiz</h2>
        <div class="row wrap">
          <input class="input" type="date" id="qdate" value="${today}" style="width:auto">
          <select class="input" id="qslot" style="width:auto">
            <option value="matin">Matin (9h)</option><option value="soir" selected>Soir (19h)</option><option value="defi">Défi du dimanche</option></select>
          <button class="btn" id="qshow">Afficher</button>
          <button class="btn btn-lamp" id="qgen">Générer</button>
        </div>
        <p class="muted small">La génération automatique tourne chaque nuit. Ici, tu peux créer les quiz des jours passés (pour remplir les archives) ou préparer jusqu'à 7 jours à l'avance. Le défi ne peut être créé que pour un dimanche.</p>
        <div id="qbox"></div>
      </section>

      <section class="panel stack">
        <h2>Banque de questions des modes</h2>
        <p>QCM : <b>${bank.qcm ?? 0}</b>, vrai ou faux : <b>${bank.tf ?? 0}</b>, juste nombre : <b>${bank.number ?? 0}</b>, chronologie : <b>${bank.chrono ?? 0}</b></p>
        <p class="muted small">Gemini la complète toutes les heures jusqu'à 600 QCM, 300 vrai ou faux, 150 juste nombre et 100 chronologies.</p>
        <button class="btn btn-sm" id="fill">Ajouter un lot maintenant</button>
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
  const inviteMsg = (code) => `Je t'invite sur Quiz du Soir : deux quiz de culture générale par jour (9h et 19h) et des modes de jeu entre amis. Connecte-toi avec Google ici : ${inviteLink(code)} (code d'invitation : ${code})`;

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
  document.getElementById('news').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (!confirm('Envoyer cette annonce à tous les joueurs abonnés ?')) return;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    const { data, error } = await sb.functions.invoke('send-push', { body: { type: 'news', title: f.title.value, body: f.body.value } });
    btn.disabled = false;
    if (error) return toast("L'envoi a échoué");
    toast(`Annonce envoyée à ${data.sent} appareil${data.sent > 1 ? 's' : ''}`);
    f.reset();
  });
  document.getElementById('fill').addEventListener('click', async (e) => {
    e.target.disabled = true;
    toast('Gemini prépare un lot de questions…');
    const { data, error } = await sb.functions.invoke('fill-bank', { body: {} });
    e.target.disabled = false;
    if (error) return toast('La génération a échoué, réessaie plus tard');
    toast(data.status === 'full' ? 'La banque est déjà pleine' : `${data.kept} questions ajoutées`);
    route();
  });

  const qbox = document.getElementById('qbox');
  const sel = () => ({ date: document.getElementById('qdate').value, slot: document.getElementById('qslot').value });
  async function showQuiz() {
    const { date, slot } = sel();
    qbox.innerHTML = spinner;
    const quiz = await rpc('admin_quiz', { p_date: date, p_slot: slot }).catch((e) => { toast(e.message); return null; });
    if (!quiz) { qbox.innerHTML = '<p class="muted">Pas encore de quiz pour cette date et ce créneau.</p>'; return; }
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
    const { date, slot } = sel();
    const existing = await rpc('admin_quiz', { p_date: date, p_slot: slot }).catch(() => null);
    if (existing && !confirm('Un quiz existe déjà pour cette date et ce créneau. Le remplacer par un nouveau ?')) return;
    e.target.disabled = true;
    qbox.innerHTML = `${spinner}<p class="muted" style="text-align:center">Gemini prépare et vérifie les questions (30 s à 1 min)…</p>`;
    const { data, error } = await sb.functions.invoke('generate-quiz', { body: { date, slot, force: !!existing } });
    e.target.disabled = false;
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch { /* rien */ }
      qbox.innerHTML = `<p class="error">${esc(msg)}</p>`;
      return;
    }
    if (data.status === 'skip') { qbox.innerHTML = `<p class="error">${esc(data.reason)}</p>`; return; }
    toast(data.status === 'created' ? 'Quiz généré' : 'Ce quiz existe déjà');
    showQuiz();
  });
}

// ---------------------------------------------------------------------
initInstall();
boot().catch((e) => render(`<div class="empty"><p class="error">${esc(e.message)}</p></div>`));
