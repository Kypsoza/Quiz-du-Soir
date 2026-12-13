// =====================================================================
// Quiz du Soir — modes de jeu à la demande
// Duel, survie, contre-la-montre, entraînement, vrai ou faux éclair,
// le juste nombre et chronologie. Les questions viennent de la banque
// remplie par Gemini ; les réponses sont vérifiées par le serveur.
// =====================================================================
import {
  state, THEMES, esc, fmtNum, siteUrl, rpc, toast, shareText, onLeave, spinner, render, timerHtml, runTimer,
} from './core.js?v=6';
import { towerIcon, seasonName } from './tower.js?v=6';

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

export const MODES = {
  duel: {
    name: 'Duel', unit: 'points', kind: 'qcm',
    icon: svg('<path d="M4 20 14 10M14 10l2-6 4 4-6 2M20 20 10 10M10 10 8 4 4 8l6 2"/>'),
    desc: 'Défie un ami sur les mêmes 10 questions. Le meilleur score gagne.',
    rules: ['10 questions à choix multiple, 20 secondes chacune', 'Bonus de rapidité comme au quiz du jour', 'Ton adversaire joue les mêmes questions quand il veut'],
  },
  survie: {
    name: 'Survie', unit: "d'affilée", kind: 'qcm',
    icon: svg('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
    desc: "Les questions s'enchaînent jusqu'à ta première erreur.",
    rules: ['15 secondes par question', 'Une erreur ou un temps écoulé et la partie s\'arrête', 'Ton score : le nombre de bonnes réponses d\'affilée'],
  },
  clm: {
    name: 'Contre-la-montre', unit: 'bonnes réponses', kind: 'qcm',
    icon: svg('<circle cx="12" cy="13" r="7.5"/><path d="M12 13V9M10 2.5h4M18.5 6.5l1.5-1.5"/>'),
    desc: 'Un maximum de bonnes réponses en 60 secondes.',
    rules: ['60 secondes au total', 'Les erreurs ne coûtent rien : enchaîne', 'Ton score : le nombre de bonnes réponses'],
  },
  vf: {
    name: 'Vrai ou faux éclair', unit: 'points', kind: 'tf',
    icon: svg('<path d="M13 2 5 14h6l-1 8 8-12h-6l1-8z"/>'),
    desc: '20 affirmations, 5 secondes chacune. Fie-toi à ton instinct.',
    rules: ['20 affirmations, 5 secondes pour chacune', 'Bonne réponse : 50 points, plus jusqu\'à 50 de bonus de rapidité', 'Clavier : V pour vrai, F pour faux'],
  },
  juste_nombre: {
    name: 'Le juste nombre', unit: 'points', kind: 'number',
    icon: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8"/>'),
    desc: 'Une année, une distance, une population… Plus tu es proche, plus tu marques.',
    rules: ['5 questions, 30 secondes chacune', 'Jusqu\'à 100 points par question selon ton écart', 'Réponse exacte ou presque : 100 points'],
  },
  chrono: {
    name: 'Chronologie', unit: 'points', kind: 'chrono',
    icon: svg('<path d="M3 12h18M6 12V8M10 12v6M14 12V7M18 12v5"/>'),
    desc: 'Remets 4 événements dans l\'ordre, sur 5 manches.',
    rules: ['5 manches de 4 éléments à classer', '25 points par élément à la bonne place', 'Déplace les éléments avec les flèches, puis valide'],
  },
  entrainement: {
    name: 'Entraînement', unit: 'points', kind: 'qcm',
    icon: svg('<path d="M4 5.5A2 2 0 0 1 6 4h13v14H6a2 2 0 0 0-2 2zM4 20V5.5M8 8h7"/>'),
    desc: 'Révise le thème de ton choix, sans classement.',
    rules: ['10 questions sur le thème choisi', '20 secondes chacune, bonus de rapidité', 'Ne compte dans aucun classement'],
  },
};
const RANKED = ['survie', 'clm', 'vf', 'juste_nombre', 'chrono'];
const MIN_BANK = { qcm: 30, tf: 20, number: 5, chrono: 5 };

export function modeBoardHtml(rows, mode) {
  if (!rows.length) {
    return `<div class="panel empty stack"><p>Personne n'a encore joué à ce mode.</p>
      <a class="btn btn-lamp" href="#/jeu/${mode}">Jouer</a></div>`;
  }
  return `<ol class="list panel panel-tight">${rows.map((r) => `<li class="${r.is_me ? 'me' : ''}">
    <span class="rank${r.rank <= 3 ? ` r${r.rank}` : ''}">${r.rank}</span>
    <span class="who">${esc(r.pseudo)}${r.is_me ? ' <span class="muted small">(toi)</span>' : ''}</span>
    <span class="muted small">${r.played} partie${r.played > 1 ? 's' : ''}</span>
    <span class="pts">${fmtNum(r.score)}</span></li>`).join('')}</ol>`;
}

// ---------------------------------------------------------------------
// Page des modes
// ---------------------------------------------------------------------
export async function viewModes(alive) {
  const [data, tower] = await Promise.all([rpc('my_modes'), rpc('tower_info').catch(() => null)]);
  if (!alive()) return;
  const bank = data.bank ?? {};
  const ready = (kind) => (bank[kind] ?? 0) >= MIN_BANK[kind];

  const duelRow = (d) => {
    let chip; let href = `#/jeu/duel/${d.id}`;
    if (!d.me) chip = '<span class="chip todo">À jouer</span>';
    else if (!d.me.finished) chip = '<span class="chip todo">En cours</span>';
    else if (!d.them?.finished) chip = '<span class="chip">En attente</span>';
    else {
      const a = d.me.score, b = d.them.score;
      chip = `<span class="chip ${a > b ? 'done' : a < b ? 'lost' : ''}">${a > b ? 'Gagné' : a < b ? 'Perdu' : 'Égalité'}</span>
        <span class="pts">${fmtNum(a)} – ${fmtNum(b)}</span>`;
    }
    return `<li><a class="item" href="${href}"><span class="who">${d.mine ? 'Contre' : 'Défi de'} ${esc(d.other)}</span>${chip}</a></li>`;
  };

  render(`
    <div class="page-head"><div><h1>Modes de jeu</h1>
      <p class="muted">Pour jouer entre deux quiz et battre les records de tes amis.</p></div></div>
    <div class="stack-lg">
      ${tower ? `<a class="tower-card" href="#/tour">
        <span class="mode-ico mode-ico-lg mode-tour">${towerIcon}</span>
        <div><h2>La Tour des défis</h2>
          <p class="small">Saison de ${esc(seasonName(tower.season))}. ${tower.run ? `Ascension en cours, étage ${tower.run.floor}.` : tower.best_floor ? `Ton record : étage ${tower.best_floor}.` : 'Une tour sans fin, la même pour tous.'}</p></div>
        <span class="chip todo">${tower.run ? 'Reprendre' : 'Grimper'}</span></a>` : ''}
      <section class="mode-card mode-duel-card">
        <div class="row"><span class="mode-ico mode-duel">${MODES.duel.icon}</span><div><h2>Duel</h2>
          <p class="muted small">${esc(MODES.duel.desc)}</p></div></div>
        <a class="btn btn-lamp btn-block ${ready('qcm') ? '' : 'is-disabled'}" href="${ready('qcm') ? '#/duel' : '#/modes'}">Défier un ami</a>
        ${data.duels.length ? `<ul class="list panel-tight">${data.duels.map(duelRow).join('')}</ul>` : ''}
      </section>
      <div class="mode-grid">
        ${RANKED.map((m) => {
          const M = MODES[m]; const rec = data.records[m]; const ok = ready(M.kind);
          return `<a class="mode-card ${ok ? '' : 'is-disabled'}" href="${ok ? `#/jeu/${m}` : '#/modes'}">
            <span class="mode-ico mode-${m}">${M.icon}</span>
            <h3>${esc(M.name)}</h3>
            <p class="muted small">${esc(M.desc)}</p>
            <p class="mode-rec">${ok ? (rec ? `Record : <b>${fmtNum(rec.best)}</b> ${esc(M.unit)}` : 'Pas encore joué') : 'Questions en préparation…'}</p>
          </a>`;
        }).join('')}
      </div>
      <section class="panel stack">
        <div class="row"><span class="mode-ico mode-entrainement">${MODES.entrainement.icon}</span><div><h2>Entraînement</h2>
          <p class="muted small">${esc(MODES.entrainement.desc)}</p></div></div>
        <div class="chips">${THEMES.map((t) => {
          const n = data.bank_themes?.[t] ?? 0;
          return n >= 10 ? `<a class="chip-btn" href="#/jeu/entrainement/${encodeURIComponent(t)}">${esc(t)}</a>`
            : `<span class="chip-btn is-waiting" title="Questions en préparation">${esc(t)} <small>${n}/10</small></span>`;
        }).join('')}</div>
        ${THEMES.some((t) => (data.bank_themes?.[t] ?? 0) < 10)
          ? '<p class="muted small">Les thèmes grisés sont en préparation : Gemini écrit leurs questions et ils s\'ouvrent dès que 10 sont prêtes.</p>' : ''}
      </section>
    </div>`, { tab: 'modes' });
}

// ---------------------------------------------------------------------
// Choix de l'adversaire
// ---------------------------------------------------------------------
export async function viewDuelPicker(alive) {
  const members = await rpc('members_list');
  if (!alive()) return;
  render(`
    <a class="back" href="#/modes">‹ Modes</a>
    <div class="page-head"><div><h1>Qui veux-tu défier ?</h1>
      <p class="muted">Vous jouerez les mêmes 10 questions, chacun quand il veut. Ton adversaire verra le défi sur sa page d'accueil.</p></div></div>
    ${members.length ? `<ul class="list panel panel-tight">${members.map((m) => `<li>
        <span class="who">${esc(m.pseudo)}</span>
        <button class="btn btn-sm btn-lamp" data-id="${m.id}">Défier</button></li>`).join('')}</ul>`
      : '<div class="panel empty">Invite d\'autres joueurs pour pouvoir les défier.</div>'}`, { tab: 'modes' });
  document.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const id = await rpc('create_duel', { p_opponent: b.dataset.id });
      location.hash = `#/jeu/duel/${id}`;
    } catch (e) { toast(e.message); b.disabled = false; }
  }));
}

// ---------------------------------------------------------------------
// Moteur de partie
// ---------------------------------------------------------------------
const isYearUnit = (u) => /ann/i.test(u || '');
const fmtValue = (v, unit) => (isYearUnit(unit) ? (v < 0 ? `${-v} av. J.-C.` : String(v)) : `${fmtNum(v)} ${unit || ''}`.trim());
const fmtYear = (y) => (y < 0 ? `${-y} av. J.-C.` : String(y));
const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

export async function viewRun(alive, mode, arg) {
  const M = MODES[mode];
  if (!M) throw new Error('Mode inconnu');
  const theme = mode === 'entrainement' ? arg : null;
  const duelId = mode === 'duel' ? Number(arg) : null;
  let run = null;

  const begin = async () => {
    run = await rpc('start_run', { p_mode: mode, p_theme: theme, p_duel_id: duelId });
    if (!alive()) return;
    if (run.finished) return end();
    await next();
  };

  // Duel déjà commencé ou terminé : on reprend directement.
  if (mode === 'duel') {
    run = await rpc('start_run', { p_mode: 'duel', p_duel_id: duelId });
    if (!alive()) return;
    if (run.finished) return end();
    if (run.answered > 0) return next();
  }

  render(`
    <a class="back" href="#/modes">‹ Modes</a>
    <div class="mode-intro stack-lg">
      <span class="mode-ico mode-ico-lg mode-${mode}">${M.icon}</span>
      <div class="stack">
        <h1>${esc(M.name)}${theme ? ` : ${esc(theme)}` : ''}</h1>
        <p class="muted">${esc(M.desc)}</p>
        <ul class="rules">${M.rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      </div>
      <button class="btn btn-lamp btn-block" id="go">Commencer</button>
    </div>`, { tab: null });
  const go = document.getElementById('go');
  go.focus({ preventScroll: true });
  go.addEventListener('click', () => { go.disabled = true; begin().catch((e) => { toast(e.message); go.disabled = false; }); });

  // -------------------------------------------------------------------
  let keyHandler = null;
  const setKeys = (fn) => {
    if (keyHandler) document.removeEventListener('keydown', keyHandler);
    keyHandler = fn;
    if (fn) document.addEventListener('keydown', fn);
  };
  onLeave(() => setKeys(null));
  let globalStop = null;

  async function next() {
    const q = await rpc('next_run_question', { p_run: run.run_id });
    if (!alive()) return;
    if (q.done) return end();
    show(q);
  }

  function topBar(q) {
    let center = '';
    if (q.total) {
      center = `<div class="progress" aria-hidden="true">${Array.from({ length: q.total }, (_, i) =>
        `<i class="${i < q.position - 1 ? 'done' : i === q.position - 1 ? 'now' : ''}"></i>`).join('')}</div>`;
    } else if (mode === 'clm') {
      center = '<div class="gbar" aria-hidden="true"><i id="gfill"></i></div><b class="gtime" id="gtime"></b>';
    } else {
      center = `<span class="muted small" style="flex:1;text-align:center">Question ${q.position}</span>`;
    }
    const score = mode === 'survie' ? `Série ${q.correct}` : mode === 'clm' ? `${q.correct} bonne${q.correct > 1 ? 's' : ''}` : `${fmtNum(q.score)} pts`;
    return `<div class="play-top"><a class="link" href="#/modes">Quitter</a>${center}<span class="score-pill" id="spill">${score}</span></div>`;
  }

  function startGlobal(q) {
    if (mode !== 'clm' || globalStop) return;
    const endAt = performance.now() + q.ends_in_ms;
    const total = 60000;
    let raf = 0; let stopped = false;
    const frame = () => {
      if (stopped) return;
      const left = endAt - performance.now();
      const fill = document.getElementById('gfill');
      const t = document.getElementById('gtime');
      if (fill) fill.style.width = `${Math.max(0, (left / total) * 100)}%`;
      if (t) t.textContent = `${Math.max(0, Math.ceil(left / 1000))} s`;
      if (left <= 0) { stopped = true; setKeys(null); next().catch((e) => toast(e.message)); return; }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    globalStop = () => { stopped = true; cancelAnimationFrame(raf); };
    onLeave(globalStop);
  }

  function show(q) {
    const strict = ['survie', 'vf'].includes(mode);
    const seconds = q.seconds;
    const p = q.payload;
    let body = '';
    if (q.kind === 'qcm') {
      body = `<h2 class="q-text">${esc(p.prompt)}</h2><div class="choices">${p.choices.map((c, i) =>
        `<button class="choice" data-i="${i}"><span class="key">${'ABCD'[i]}</span><span>${esc(c)}</span></button>`).join('')}</div>`;
    } else if (q.kind === 'tf') {
      body = `<h2 class="q-text tf-text">${esc(p.statement)}</h2>
        <div class="tf-row"><button class="tf-btn tf-true" data-v="1">Vrai</button><button class="tf-btn tf-false" data-v="0">Faux</button></div>`;
    } else if (q.kind === 'number') {
      body = `<h2 class="q-text">${esc(p.prompt)}</h2>
        <form class="num-form" id="numf"><input class="input num-input" name="v" inputmode="decimal" autocomplete="off" placeholder="Ta réponse" aria-label="Ta réponse" required>
        <span class="num-unit">${esc(p.unit)}</span></form>
        <button class="btn btn-lamp btn-block" id="send" style="margin-top:14px">Valider</button>`;
    } else if (q.kind === 'chrono') {
      body = `<h2 class="q-text">${esc(p.prompt)}</h2>
        <ol class="chrono-list" id="clist"></ol>
        <button class="btn btn-lamp btn-block" id="send" style="margin-top:14px">Valider cet ordre</button>`;
    }
    render(`
      ${topBar(q)}
      <article class="q-card">
        <div class="q-head">
          <span class="q-theme">${esc(q.theme)}${q.total ? ` · ${q.position}/${q.total}` : ''}</span>
          ${seconds ? timerHtml(seconds) : ''}
        </div>
        ${body}
        <p class="late-note" id="overtime" hidden>Temps écoulé : tu peux encore répondre, sans bonus.</p>
        <div id="verdict"></div>
      </article>`);
    startGlobal(q);

    let sent = false;
    let stopTimer = () => {};
    const submit = async (answer, onShown) => {
      if (sent) return;
      sent = true;
      stopTimer();
      $all('button.choice, .tf-btn, #send, .chrono-list button').forEach((b) => { b.disabled = true; });
      let r;
      try {
        r = await rpc('answer_run', { p_run: run.run_id, p_question_id: q.question_id, p_answer: answer });
      } catch (e) {
        if (/déjà/.test(e.message)) return next();
        if (/terminée/.test(e.message)) return end();
        toast(e.message); sent = false;
        $all('button.choice, .tf-btn, #send, .chrono-list button').forEach((b) => { b.disabled = false; });
        return;
      }
      if (!alive()) return;
      setKeys(null);
      const sp = document.getElementById('spill');
      if (sp) sp.textContent = mode === 'survie' ? `Série ${r.correct_count}` : mode === 'clm' ? `${r.correct_count} bonne${r.correct_count > 1 ? 's' : ''}` : `${fmtNum(r.score)} pts`;
      onShown(r);
    };

    if (seconds) {
      stopTimer = runTimer(document.getElementById('timer'), seconds, q.elapsed_ms, () => {
        if (strict) submit(null, feedback);
        else document.getElementById('overtime').hidden = false;
      }, { lowAt: Math.min(5, Math.ceil(seconds / 3)) });
    }

    // ---- Affichage du résultat de la question
    function verdictBox(r, title, detail, extra = '') {
      const nextLabel = r.finished ? 'Voir le résultat' : 'Suivante';
      document.getElementById('verdict').innerHTML = `
        <div class="verdict ${r.correct ? 'ok' : 'ko'}">
          <h3>${title} <span class="pts">+${fmtNum(r.points)}</span></h3>
          ${detail ? `<p class="muted small">${detail}</p>` : ''}
          ${extra}
          ${r.explanation ? `<p>${esc(r.explanation)}</p>` : ''}
          <div class="row" style="justify-content:flex-end;margin-top:14px">
            <button class="btn btn-lamp" id="next">${nextLabel}</button></div>
        </div>`;
      const nb = document.getElementById('next');
      nb.focus({ preventScroll: true });
      nb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      nb.addEventListener('click', () => { nb.disabled = true; (r.finished ? end() : next()).catch((e) => toast(e.message)); });
    }

    function feedback(r) {
      const sol = r.solution;
      if (q.kind === 'qcm') {
        $all('button.choice').forEach((b, j) => {
          if (j === sol.index) b.classList.add('right');
          else if (b.classList.contains('picked')) b.classList.add('wrong');
          else b.classList.add('dim');
        });
        if (mode === 'clm') { setTimeout(() => alive() && next().catch((e) => toast(e.message)), 350); return; }
        if (mode === 'survie' && r.correct && !r.finished) { setTimeout(() => alive() && next().catch((e) => toast(e.message)), 900); return; }
        const title = r.late ? 'Temps écoulé' : r.correct ? 'Bonne réponse' : 'Raté';
        verdictBox(r, title, r.correct && mode !== 'survie' ? `en ${String(r.elapsed).replace('.', ',')} s` : '');
      } else if (q.kind === 'tf') {
        const truthBtn = document.querySelector(`.tf-btn[data-v="${sol.truth ? 1 : 0}"]`);
        truthBtn.classList.add('right');
        document.querySelector('.q-card').classList.add(r.correct ? 'flash-ok' : 'flash-ko');
        setTimeout(() => alive() && (r.finished ? end() : next()).catch((e) => toast(e.message)), r.correct ? 550 : 1100);
      } else if (q.kind === 'number') {
        const mine = answerValue;
        const extra = `<p class="num-sol">Réponse : <b>${esc(fmtValue(sol.value, p.unit))}</b>${mine != null ? `<br><span class="muted small">Tu as répondu ${esc(fmtValue(mine, p.unit))}</span>` : ''}</p>`;
        verdictBox(r, r.points >= 90 ? 'Dans le mille' : r.points >= 50 ? 'Pas loin' : r.points > 0 ? 'Un peu loin' : 'Raté', '', extra);
      } else if (q.kind === 'chrono') {
        const items = [...document.querySelectorAll('#clist li')];
        items.forEach((li, pos) => {
          const idx = Number(li.dataset.i);
          li.classList.add(sol.order[pos] === idx ? 'right' : 'wrong');
          li.querySelector('.ch-year').textContent = fmtYear(sol.years[idx]);
        });
        verdictBox(r, r.correct ? 'Parfait' : `${r.matches} sur 4 à la bonne place`, '');
      }
    }

    // ---- Interactions selon le type
    let answerValue = null;
    if (q.kind === 'qcm') {
      const btns = $all('button.choice');
      const pick = (i) => { if (sent) return; btns[i].classList.add('picked'); submit({ index: i }, feedback); };
      btns.forEach((b, i) => b.addEventListener('click', () => pick(i)));
      setKeys((e) => { const i = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()]; if (i !== undefined) pick(i); });
    } else if (q.kind === 'tf') {
      const pick = (v) => submit({ truth: v }, feedback);
      $all('.tf-btn').forEach((b) => b.addEventListener('click', () => { b.classList.add('picked'); pick(b.dataset.v === '1'); }));
      setKeys((e) => {
        const k = e.key.toLowerCase();
        if (k === 'v' || k === 'arrowleft') { document.querySelector('.tf-true').classList.add('picked'); pick(true); }
        if (k === 'f' || k === 'arrowright') { document.querySelector('.tf-false').classList.add('picked'); pick(false); }
      });
    } else if (q.kind === 'number') {
      const form = document.getElementById('numf');
      const input = form.v;
      input.focus({ preventScroll: true });
      const go = (e) => {
        e?.preventDefault();
        const v = Number(String(input.value).replace(/[\s  ]/g, '').replace(',', '.'));
        if (!input.value.trim() || !Number.isFinite(v)) { toast('Entre un nombre'); input.focus(); return; }
        answerValue = v;
        input.disabled = true;
        submit({ value: v }, feedback);
      };
      form.addEventListener('submit', go);
      document.getElementById('send').addEventListener('click', go);
    } else if (q.kind === 'chrono') {
      const order = p.items.map((_, i) => i);
      const list = document.getElementById('clist');
      const draw = () => {
        list.innerHTML = order.map((idx, pos) => `<li data-i="${idx}">
          <span class="ch-pos">${pos + 1}</span><span class="ch-label">${esc(p.items[idx])}</span><span class="ch-year"></span>
          <span class="ch-move"><button type="button" data-up="${pos}" aria-label="Monter" ${pos === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-down="${pos}" aria-label="Descendre" ${pos === order.length - 1 ? 'disabled' : ''}>↓</button></span></li>`).join('');
        list.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => {
          const i = Number(b.dataset.up); [order[i - 1], order[i]] = [order[i], order[i - 1]]; draw();
          list.querySelector(`[data-up="${i - 1}"]`)?.focus();
        }));
        list.querySelectorAll('[data-down]').forEach((b) => b.addEventListener('click', () => {
          const i = Number(b.dataset.down); [order[i + 1], order[i]] = [order[i], order[i + 1]]; draw();
          list.querySelector(`[data-down="${i + 1}"]`)?.focus();
        }));
      };
      draw();
      document.getElementById('send').addEventListener('click', () => submit({ order: [...order] }, feedback));
    }
  }

  async function end() {
    globalStop?.();
    setKeys(null);
    const rv = await rpc('run_review', { p_run: run.run_id });
    if (!alive()) return;
    const prev = rv.previous_best;
    const record = RANKED.includes(mode) && rv.score > 0 && (prev == null || rv.score > prev);
    let duelHtml = '';
    if (mode === 'duel') {
      const o = rv.opponent;
      if (o?.finished) {
        const res = rv.score > o.score ? 'Victoire !' : rv.score < o.score ? 'Défaite' : 'Égalité';
        duelHtml = `<div class="duel-score"><div><b>${fmtNum(rv.score)}</b><span>Toi</span></div><span class="vs">${res}</span>
          <div><b>${fmtNum(o.score)}</b><span>${esc(o.pseudo)}</span></div></div>`;
      } else {
        duelHtml = `<p class="muted">${esc(o?.pseudo ?? 'Ton adversaire')} n'a pas encore joué. Le résultat apparaîtra dans l'onglet Modes.</p>`;
      }
    }
    const summary = mode === 'survie' ? `${rv.correct} bonne${rv.correct > 1 ? 's' : ''} réponse${rv.correct > 1 ? 's' : ''} d'affilée`
      : mode === 'clm' ? `${rv.correct} bonne${rv.correct > 1 ? 's' : ''} réponse${rv.correct > 1 ? 's' : ''} sur ${rv.answered} en 60 secondes`
        : `${rv.correct}/${rv.answered} ${mode === 'chrono' ? 'manches parfaites' : 'bonnes réponses'}`;
    const shareMsg = `${M.name}${theme ? ` (${theme})` : ''} sur Quiz du Soir : ${fmtNum(rv.score)} ${M.unit}${record ? ', nouveau record !' : ''}\n${siteUrl()}`;
    render(`
      <div class="result stack-lg" style="padding-top:16px">
        <div class="stack">
          <span class="mode-ico mode-ico-lg mode-${mode}" style="margin:0 auto">${M.icon}</span>
          <p class="muted">${esc(M.name)}${theme ? ` : ${esc(theme)}` : ''}</p>
          <div class="big">${fmtNum(rv.score)}</div>
          <p><b>${esc(M.unit)}</b>, ${summary}.</p>
          ${record ? '<p class="record">Nouveau record personnel</p>' : prev != null && RANKED.includes(mode) ? `<p class="muted small">Ton record : ${fmtNum(prev)}</p>` : ''}
          ${duelHtml}
        </div>
        <div class="stack">
          ${mode !== 'duel' ? '<button class="btn btn-lamp btn-block" id="again">Rejouer</button>' : ''}
          <button class="btn btn-block" id="share">Partager</button>
          <a class="btn btn-ghost btn-block" href="#/modes">Retour aux modes</a>
        </div>
        ${rv.questions.length ? `<details class="review-box"><summary>Voir les réponses</summary>${rv.questions.map(reviewItem).join('')}</details>` : ''}
      </div>`);
    document.getElementById('again')?.addEventListener('click', reload);
    document.getElementById('share').addEventListener('click', () => shareText(shareMsg));
  }
}

function reviewItem(q) {
  const p = q.payload; const s = q.solution; const a = q.answer || {};
  let body = '';
  if (q.kind === 'qcm') {
    body = `<h3>${esc(p.prompt)}</h3><ol>${p.choices.map((c, i) =>
      `<li class="${i === s.index ? 'right' : i === a.index ? 'wrong' : ''}">${esc(c)}</li>`).join('')}</ol>`;
  } else if (q.kind === 'tf') {
    body = `<h3>${esc(p.statement)}</h3><p class="${q.is_correct ? 'ok-text' : 'ko-text'}">${s.truth ? 'Vrai' : 'Faux'}</p>`;
  } else if (q.kind === 'number') {
    body = `<h3>${esc(p.prompt)}</h3><p>Réponse : <b>${esc(fmtValue(s.value, p.unit))}</b>${a.value != null ? `, toi : ${esc(fmtValue(a.value, p.unit))}` : ''}</p>`;
  } else if (q.kind === 'chrono') {
    body = `<h3>${esc(p.prompt)}</h3><ol>${s.order.map((i) => `<li class="right">${esc(p.items[i])} (${fmtYear(s.years[i])})</li>`).join('')}</ol>`;
  }
  return `<article class="review-item"><div class="row between"><span class="q-theme">${esc(q.theme)}</span>
    <span class="chip ${q.is_correct ? 'done' : ''}">+${fmtNum(q.points)}</span></div>${body}
    ${q.kind !== 'chrono' ? `<p class="expl">${esc(q.explanation)}</p>` : ''}</article>`;
}

function $all(sel) { return [...document.querySelectorAll(sel)]; }
