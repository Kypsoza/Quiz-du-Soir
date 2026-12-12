// =====================================================================
// Quiz du Soir — la Tour des défis
// Une tour sans fin, la même pour tout le monde, renouvelée chaque mois.
// 3 vies par ascension, paliers tous les 10 étages, 4 jokers,
// un pouvoir à choisir tous les 5 étages.
// =====================================================================
import { state, esc, fmtNum, siteUrl, rpc, toast, shareText, onLeave, spinner, render, timerHtml, runTimer } from './core.js?v=4';

const JOKERS = {
  fifty: { label: '50:50', title: 'Retire deux mauvaises réponses' },
  public: { label: 'Public', title: 'Montre ce qu\'ont répondu les autres joueurs à cet étage' },
  swap: { label: 'Changer', title: 'Remplace la question par la question de secours de l\'étage' },
  time: { label: 'Temps ×2', title: 'Double le chrono de cette question' },
};

export const POWERS = {
  vie: { name: 'Second souffle', desc: 'Une vie de plus (5 au maximum).' },
  bouclier: { name: 'Bouclier', desc: 'Ta prochaine erreur ne te coûtera pas de vie.' },
  temps: { name: 'Sablier', desc: '+5 secondes à chaque question, jusqu\'à la fin de l\'ascension.' },
  'joker:fifty': { name: 'Recharge 50:50', desc: 'Ton joker 50:50 redevient utilisable.' },
  'joker:public': { name: 'Recharge Public', desc: 'Ton joker Public redevient utilisable.' },
  'joker:swap': { name: 'Recharge Changer', desc: 'Ton joker Changer redevient utilisable.' },
  'joker:time': { name: 'Recharge Temps ×2', desc: 'Ton joker Temps ×2 redevient utilisable.' },
};

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const seasonName = (s) => { const [y, m] = s.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const LEVEL_NAME = ['', 'Les fondations', 'Les étages du milieu', 'Les hauteurs', 'Le vertige', 'Les cimes'];
const levelOf = (floor) => Math.min(5, 1 + Math.floor((floor - 1) / 20));

const heart = (on) => `<svg class="heart ${on ? 'on' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>`;
const shieldIco = '<svg class="shield-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6z"/></svg>';
export const towerIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 21V9l5-5 5 5v12M7 21h10M10 21v-4h4v4M10 12h4"/></svg>';

export function towerBoardHtml(rows) {
  if (!rows.length) return `<div class="panel empty stack"><p>Personne n'a encore grimpé cette saison.</p><a class="btn btn-lamp" href="#/tour">Grimper</a></div>`;
  return `<ol class="list panel panel-tight">${rows.map((r) => `<li class="${r.is_me ? 'me' : ''}">
    <span class="rank${r.rank <= 3 ? ` r${r.rank}` : ''}">${r.rank}</span>
    <span class="who">${esc(r.pseudo)}${r.is_me ? ' <span class="muted small">(toi)</span>' : ''}
      ${r.climbing ? '<br><span class="climbing">en ascension</span>' : ''}</span>
    <span class="muted small">${r.attempts} ascension${r.attempts > 1 ? 's' : ''}</span>
    <span class="pts">Étage ${r.best_floor}</span></li>`).join('')}</ol>`;
}

// Petite tour : les 10 étages du palier en cours, ton record en surbrillance.
function towerViz(best, checkpoint) {
  const base = Math.floor(Math.max(best, 1) / 10) * 10 + (best % 10 === 0 && best > 0 ? -10 : 0);
  const floors = Array.from({ length: 10 }, (_, i) => base + 10 - i);
  return `<div class="tower-viz" aria-hidden="true">
    <div class="tv-top">Palier ${base + 10}</div>
    ${floors.map((f) => `<div class="tv-floor ${f <= best ? 'done' : ''} ${f === best ? 'me' : ''} ${f % 5 === 0 ? 'pw' : ''}">
      <span>${f}</span>${f === best ? '<b>toi</b>' : ''}</div>`).join('')}
    <div class="tv-base">${base === 0 ? 'Entrée' : `Palier ${base}`}</div>
  </div>`;
}

// ---------------------------------------------------------------------
// Page de la tour
// ---------------------------------------------------------------------
export async function viewTower(alive) {
  const info = await rpc('tower_info');
  if (!alive()) return;
  const days = Math.max(1, Math.ceil((new Date(info.season_end) - Date.now()) / 864e5));
  const run = info.run;
  const me = info.board.find((r) => r.is_me);
  render(`
    <a class="back" href="#/modes">‹ Modes</a>
    <section class="tower-hero">
      <div class="tower-hero-text stack">
        <p class="muted small">Saison de ${esc(seasonName(info.season))}, encore ${days} jour${days > 1 ? 's' : ''}</p>
        <h1>La Tour des défis</h1>
        <p>Une tour sans fin, la même pour tout le monde. Monte le plus haut possible.</p>
        <div class="tower-stats">
          <div><b>${info.best_floor}</b><span>ton record</span></div>
          <div><b>${me ? `${me.rank}e` : '–'}</b><span>au classement</span></div>
          <div><b>${run ? run.floor : info.checkpoint}</b><span>${run ? 'étage en cours' : 'prochain départ'}</span></div>
        </div>
      </div>
      ${towerViz(info.best_floor, info.checkpoint)}
    </section>
    <div class="stack" style="margin-top:18px">
      ${run
        ? `<a class="btn btn-lamp btn-block" href="#/tour/jeu">Reprendre l'ascension (étage ${run.floor}, ${run.lives} vie${run.lives > 1 ? 's' : ''})</a>`
        : `<button class="btn btn-lamp btn-block" id="climb">${info.checkpoint > 1 ? `Repartir du palier, étage ${info.checkpoint}` : 'Commencer l\'ascension'}</button>`}
      <details class="panel rules-box"><summary>Les règles</summary>
        <ul class="rules">
          <li>Chaque étage est une question, la même pour tous les joueurs. Plus tu montes, plus c'est difficile.</li>
          <li>Tu as 3 vies. Une erreur ou un temps écoulé coûte une vie, mais tu continues à monter.</li>
          <li>À 0 vie, l'ascension s'arrête. Tu recommences au dernier palier franchi (tous les 10 étages).</li>
          <li>4 jokers par ascension : 50:50, Public, Changer de question, Temps ×2.</li>
          <li>Tous les 5 étages, choisis un pouvoir parmi trois : vie, bouclier, sablier ou recharge de joker.</li>
          <li>Ascensions illimitées. Chaque mois, nouvelle tour et nouveau classement.</li>
        </ul></details>
      <h2 style="margin-top:12px">Classement de la saison</h2>
      ${towerBoardHtml(info.board)}
    </div>`, { tab: 'modes' });
  document.getElementById('climb')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await rpc('tower_start'); location.hash = '#/tour/jeu'; } catch (err) { toast(err.message); e.target.disabled = false; }
  });
}

// ---------------------------------------------------------------------
// Ascension
// ---------------------------------------------------------------------
export async function viewTowerPlay(alive) {
  const info = await rpc('tower_info');
  if (!alive()) return;
  let st = info.run ?? await rpc('tower_start');
  if (!alive()) return;
  const runId = st.run_id;
  let keyHandler = null;
  const setKeys = (fn) => { if (keyHandler) document.removeEventListener('keydown', keyHandler); keyHandler = fn; if (fn) document.addEventListener('keydown', fn); };
  onLeave(() => setKeys(null));
  let retry = null;
  onLeave(() => clearTimeout(retry));

  async function load() {
    const q = await rpc('tower_question', { p_run: runId });
    if (!alive()) return;
    st = q.state;
    if (q.season_over) return showEnd({ season: true });
    if (st.finished) return showEnd({});
    if (st.power_offer) return showPowers();
    if (q.building) {
      render(`${top()}<div class="panel empty stack"><div class="spinner" style="margin:0 auto"></div>
        <p>Gemini construit l'étage ${st.floor}…</p><p class="muted small">Les étages se préparent à la demande, ça prend environ une minute.</p></div>`);
      retry = setTimeout(() => alive() && load().catch((e) => toast(e.message)), 10000);
      return;
    }
    show(q);
  }

  function top() {
    const max = Math.max(3, st.lives);
    return `<div class="play-top tower-top">
      <a class="link" href="#/tour">Pause</a>
      <div class="tower-floor">Étage <b>${st.floor}</b></div>
      <div class="hearts" aria-label="${st.lives} vie${st.lives > 1 ? 's' : ''}">${Array.from({ length: max }, (_, i) => heart(i < st.lives)).join('')}${st.shield ? shieldIco : ''}</div>
    </div>`;
  }

  function show(q) {
    const lvl = levelOf(q.floor);
    const hidden = new Set(q.hidden ?? []);
    const pub = q.public_stats;
    render(`
      ${top()}
      <p class="tower-level">${esc(LEVEL_NAME[lvl])}${q.floor % 5 === 0 ? ', pouvoir à la clé' : ''}${q.floor % 10 === 0 ? ', palier' : ''}</p>
      <article class="q-card">
        <div class="q-head">
          <span class="q-theme">${esc(q.theme)}${q.swapped_from ? ' · question de secours' : ''}</span>
          ${timerHtml(q.seconds)}
        </div>
        <h2 class="q-text">${esc(q.prompt)}</h2>
        <div class="choices">${q.choices.map((c, i) => `<button class="choice ${hidden.has(i) ? 'gone' : ''}" data-i="${i}" ${hidden.has(i) ? 'disabled' : ''}>
          <span class="key">${'ABCD'[i]}</span><span>${esc(c)}</span>
          ${pub ? `<span class="pub"><i style="width:${Math.round((100 * pub.counts[i]) / pub.total)}%"></i><em>${Math.round((100 * pub.counts[i]) / pub.total)} %</em></span>` : ''}
        </button>`).join('')}</div>
        ${pub ? `<p class="muted small" style="margin-top:8px">Réponses de ${pub.total} joueur${pub.total > 1 ? 's' : ''} passé${pub.total > 1 ? 's' : ''} par cet étage.</p>` : ''}
        <div class="jokers">${Object.entries(JOKERS).map(([k, j]) =>
          `<button class="joker" data-j="${k}" title="${esc(j.title)}" ${st.jokers[k] ? '' : 'disabled'}>${esc(j.label)}</button>`).join('')}</div>
        <div id="verdict"></div>
      </article>`);

    let sent = false;
    const btns = [...document.querySelectorAll('.choice')];
    const stop = runTimer(document.getElementById('timer'), q.seconds, q.elapsed_ms, () => submit(null));

    async function submit(choice) {
      if (sent) return;
      sent = true;
      stop();
      setKeys(null);
      btns.forEach((b) => { b.disabled = true; });
      document.querySelectorAll('.joker').forEach((b) => { b.disabled = true; });
      if (choice != null) btns[choice].classList.add('picked');
      let r;
      try {
        r = await rpc('tower_answer', { p_run: runId, p_question_id: q.question_id, p_choice: choice });
      } catch (e) {
        if (/déjà répondue|terminée/.test(e.message)) return load();
        toast(e.message); return;
      }
      if (!alive()) return;
      st = r.state;
      btns.forEach((b, j) => {
        if (j === r.correct_index) b.classList.add('right');
        else if (j === choice) b.classList.add('wrong');
        else b.classList.add('dim');
      });
      document.querySelector('.hearts').outerHTML = top().match(/<div class="hearts"[\s\S]*?<\/div>/)[0];
      let title; let cls;
      if (r.correct) { title = `Étage ${r.floor} franchi`; cls = 'ok'; }
      else if (r.shield_used) { title = 'Le bouclier t\'a protégé'; cls = 'ko'; }
      else if (r.dead) { title = 'Plus de vie'; cls = 'ko'; }
      else { title = r.late ? 'Temps écoulé : une vie en moins' : 'Raté : une vie en moins'; cls = 'ko'; }
      const label = r.dead ? 'Voir le résultat' : st.power_offer ? 'Choisir un pouvoir' : `Étage ${st.floor}`;
      document.getElementById('verdict').innerHTML = `
        <div class="verdict ${cls}">
          <h3>${esc(title)}${r.record && !r.dead ? ' <span class="pts">record</span>' : ''}</h3>
          <p>${esc(r.explanation)}</p>
          <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn btn-lamp" id="next">${esc(label)}</button></div>
        </div>`;
      const nb = document.getElementById('next');
      nb.focus({ preventScroll: true });
      nb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      nb.addEventListener('click', () => { nb.disabled = true; (r.dead ? showEnd({ floor: r.floor }) : load()).catch((e) => toast(e.message)); });
    }

    btns.forEach((b, i) => b.addEventListener('click', () => submit(i)));
    setKeys((e) => {
      const i = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()];
      if (i !== undefined && !hidden.has(i)) submit(i);
    });
    document.querySelectorAll('.joker').forEach((b) => b.addEventListener('click', async () => {
      if (sent) return;
      b.disabled = true;
      try {
        const res = await rpc('tower_joker', { p_run: runId, p_joker: b.dataset.j });
        if (res.empty) { toast(res.message); b.disabled = false; return; }
        stop(); setKeys(null);
        st = res.state;
        show(res);
      } catch (e) { toast(e.message); b.disabled = false; }
    }));
  }

  function showPowers() {
    render(`
      ${top()}
      <div class="stack" style="text-align:center;margin-top:10px">
        <h1>Étage ${st.floor - 1} franchi</h1>
        <p class="muted">Choisis un pouvoir pour la suite de l'ascension.</p>
      </div>
      <div class="powers">${st.power_offer.map((p) => `<button class="power" data-p="${esc(p)}">
        <b>${esc(POWERS[p]?.name ?? p)}</b><span>${esc(POWERS[p]?.desc ?? '')}</span></button>`).join('')}</div>`);
    document.querySelectorAll('.power').forEach((b) => b.addEventListener('click', async () => {
      document.querySelectorAll('.power').forEach((x) => { x.disabled = true; });
      try { st = await rpc('tower_power', { p_run: runId, p_power: b.dataset.p }); await load(); }
      catch (e) { toast(e.message); document.querySelectorAll('.power').forEach((x) => { x.disabled = false; }); }
    }));
  }

  async function showEnd({ season }) {
    const info2 = await rpc('tower_info');
    if (!alive()) return;
    const me = info2.board.find((r) => r.is_me);
    const reached = st.best_floor;
    const record = reached >= info2.best_floor && reached > st.start_floor - 1;
    const msg = `La Tour des défis (saison de ${seasonName(info2.season)}) : j'ai atteint l'étage ${reached}${me ? `, ${me.rank}e du classement` : ''}. À toi de grimper !\n${siteUrl()}`;
    render(`
      <div class="result stack-lg" style="padding-top:16px">
        <div class="stack">
          <span class="mode-ico mode-ico-lg mode-tour" style="margin:0 auto">${towerIcon}</span>
          <p class="muted">${season ? 'La saison est terminée' : 'Fin de l\'ascension'}</p>
          <div class="big">${reached}</div>
          <p><b>étage${reached > 1 ? 's' : ''}</b> atteint${reached > 1 ? 's' : ''}, ${st.errors} erreur${st.errors > 1 ? 's' : ''}.</p>
          ${record && reached > 0 ? '<p class="record">Nouveau record de la saison</p>' : `<p class="muted small">Ton record : étage ${info2.best_floor}</p>`}
          ${me ? `<p class="muted">Tu es ${me.rank}e sur ${info2.board.length} au classement.</p>` : ''}
          <p class="muted small">Prochaine ascension : départ à l'étage ${info2.checkpoint}.</p>
        </div>
        <div class="stack">
          <button class="btn btn-lamp btn-block" id="again">Repartir à l'étage ${info2.checkpoint}</button>
          <button class="btn btn-block" id="share">Partager</button>
          <a class="btn btn-ghost btn-block" href="#/tour">Voir le classement</a>
        </div>
      </div>`);
    document.getElementById('share').addEventListener('click', () => shareText(msg));
    document.getElementById('again').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { await rpc('tower_start'); window.dispatchEvent(new HashChangeEvent('hashchange')); }
      catch (err) { toast(err.message); e.target.disabled = false; }
    });
  }

  await load();
}
