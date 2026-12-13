// =====================================================================
// Quiz du Soir — installation de l'application (PWA)
// Android / ordinateur : bouton « Installer » (invite du navigateur).
// iPhone / iPad : explication « Partager → Sur l'écran d'accueil ».
// =====================================================================
import { store, toast } from './core.js?v=6';

let deferred = null;
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = () => /android/i.test(navigator.userAgent);

export function initInstall() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* hors ligne non disponible */ });
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    document.querySelectorAll('[data-install-card]').forEach((c) => c.remove());
    toast('Application installée');
  });
}

export function installCardHtml(inProfile) {
  if (isStandalone()) {
    return inProfile ? '<p class="muted small" style="text-align:center">Tu utilises l\'application installée.</p>' : '';
  }
  if (!inProfile && store('qds-install-later')) return '';
  return `<section class="panel install-card" data-install-card>
    <div class="row">
      <img src="icons/icon-192.png" width="48" height="48" alt="" class="install-ico">
      <div><h3>Installer l'application</h3>
        <p class="muted small">Quiz du Soir sur ton écran d'accueil, en plein écran, comme une vraie appli.</p></div>
    </div>
    <div class="row" style="margin-top:12px">
      <button class="btn btn-lamp btn-sm" data-install>Installer</button>
      ${inProfile ? '' : '<button class="link" data-install-later>Plus tard</button>'}
    </div>
    <div class="install-help" hidden></div>
  </section>`;
}

export function bindInstall() {
  document.querySelectorAll('[data-install]').forEach((b) => b.addEventListener('click', async () => {
    if (deferred) {
      deferred.prompt();
      const { outcome } = await deferred.userChoice;
      deferred = null;
      if (outcome === 'accepted') toast('Installation en cours');
      return;
    }
    const help = b.closest('.install-card').querySelector('.install-help');
    help.hidden = false;
    help.innerHTML = isIOS()
      ? `<ol><li>Ouvre cette page dans <b>Safari</b>.</li>
           <li>Touche le bouton <b>Partager</b> (le carré avec une flèche vers le haut).</li>
           <li>Choisis <b>Sur l'écran d'accueil</b>, puis <b>Ajouter</b>.</li></ol>`
      : isAndroid()
        ? `<ol><li>Ouvre cette page dans <b>Chrome</b>.</li>
             <li>Touche le menu <b>⋮</b> en haut à droite.</li>
             <li>Choisis <b>Installer l'application</b> (ou <b>Ajouter à l'écran d'accueil</b>).</li></ol>`
        : `<ol><li>Dans Chrome ou Edge, clique sur l'icône d'installation à droite de la barre d'adresse.</li>
             <li>Ou ouvre le menu <b>⋮</b>, puis <b>Installer Quiz du Soir</b>.</li></ol>`;
  }));
  document.querySelectorAll('[data-install-later]').forEach((b) => b.addEventListener('click', () => {
    store('qds-install-later', '1');
    b.closest('[data-install-card]').remove();
  }));
}
