# Quiz du Soir

Deux quiz de culture générale par jour (9h et 19h, heure de Paris), un grand défi le dimanche à 10h et sept modes de jeu à la demande. Tout est généré par Gemini. L'accès se fait sur invitation, avec un compte Google.

- **Site** : HTML/CSS/JS sans framework ni étape de build, hébergé sur GitHub Pages.
- **Base de données et connexion** : Supabase (projet `quiz-du-soir`, région Paris).
- **Génération** : fonction Supabase `generate-quiz` (Gemini) lancée par `pg_cron` pour chaque créneau, et `fill-bank` qui remplit toutes les heures la banque de questions des modes.

## Structure

```
index.html                     page unique de l'application
css/style.css                  thème sombre (par défaut) et clair
js/config.js                   URL et clé publique Supabase
js/core.js                     outils partagés (client Supabase, affichage, chrono)
js/app.js                      connexion, accueil, quiz du jour, archives, classements, profil, didacticiel, admin
js/tower.js                    la Tour des défis
js/install.js                  installation de l'application (PWA)
js/push.js                     notifications push
js/modes.js                    modes de jeu (duel, survie, contre-la-montre, entraînement, vrai ou faux, juste nombre, chronologie)
confidentialite.html           règles de confidentialité
icon.svg                       icône
supabase/migrations/           schéma SQL et planification
supabase/functions/generate-quiz/index.ts   génération des quiz du jour
supabase/functions/fill-bank/index.ts       remplissage de la banque des modes
supabase/functions/send-push/index.ts       notifications push
```

## Règles du jeu

- Quiz du matin (9h) et du soir (19h) : 10 questions à choix multiple (2 de maths du quotidien et 8 des 14 autres thèmes).
- Grand défi du dimanche (10h) : 20 questions difficiles, points doublés.
- Thèmes : maths du quotidien, sciences, histoire, géographie, littérature et arts, cinéma et musique, nature et animaux, sport, astronomie, gastronomie, technologies, langue française, mythologie, jeux vidéo et pop culture, économie et vie pratique.
- Chrono de 20 secondes par question. Une bonne réponse rapporte 100 points, plus un bonus de rapidité de 0 à 100 points. Après le chrono, une bonne réponse rapporte encore 100 points.
- Le chrono est mesuré par le serveur : recharger la page ne le remet pas à zéro.
- Un quiz compte « à l'heure » pendant 24 h après sa publication. Au-delà, c'est un rattrapage : il ne compte pas dans le classement du jour et compte à 50 % au classement général.
- Classements : par quiz (matin, soir, défi), de la journée (matin + soir), de la semaine (du lundi au dimanche) et général.
- Le didacticiel de première connexion est enregistré dans le compte (il ne réapparaît pas sur un autre appareil).
- La série compte les jours consécutifs où le joueur a fait au moins un quiz à l'heure.

## Modes de jeu

| Mode | Principe | Score |
|---|---|---|
| Duel | Mêmes 10 questions pour deux joueurs, chacun quand il veut | Points comme au quiz du jour |
| Survie | Questions jusqu'à la première erreur, 15 s chacune | Bonnes réponses d'affilée |
| Contre-la-montre | 60 s au total, les erreurs ne coûtent rien | Bonnes réponses |
| Vrai ou faux éclair | 20 affirmations, 5 s chacune | 50 points + bonus de rapidité |
| Le juste nombre | 5 questions à réponse chiffrée | Jusqu'à 100 points selon l'écart |
| Chronologie | 5 manches de 4 éléments à classer | 25 points par élément bien placé |
| Entraînement | 10 questions sur un thème choisi | Hors classement |

### La Tour des défis

Une tour sans fin, renouvelée chaque mois (saison). Chaque étage est une question à choix multiple, **la même pour tous les joueurs** (table `tower_floors`, avec une question de secours par étage). La difficulté monte par tranches de 20 étages (5 niveaux), et le chrono passe de 20 à 15 secondes au-delà de l'étage 60.

- 3 vies par ascension. Une erreur ou un temps écoulé coûte une vie, mais on continue à monter.
- Paliers tous les 10 étages : l'ascension suivante repart du dernier palier franchi.
- 4 jokers par ascension : 50:50, Public (réponses des joueurs passés par l'étage), Changer de question, Temps ×2.
- Tous les 5 étages, un pouvoir au choix parmi trois : Second souffle (+1 vie), Bouclier, Sablier (+5 s par question), recharge d'un joker.
- Ascensions illimitées. Classement de la saison en direct : étage le plus haut atteint.
- Les étages sont générés à la demande par Gemini (`fill-bank`, type `tower`), avec de l'avance sur le joueur le plus haut.

## Notifications

Notifications Web Push (fonction `send-push`, chiffrement RFC 8291 et signature VAPID en WebCrypto, sans dépendance) :

- ouverture des quiz (9h, 19h, défi du dimanche) : `pg_cron` appelle `send-push` toutes les 5 minutes, chaque quiz n'est annoncé qu'une fois (`notification_log`) ;
- défi en duel : `create_duel` prévient l'adversaire ;
- nouveautés : formulaire « Annoncer une nouveauté » dans l'administration ;
- chaque joueur choisit ce qu'il reçoit dans son profil (quiz, duels, nouveautés) et peut s'envoyer une notification de test.

Les clés VAPID sont créées par la fonction au premier lancement et stockées dans `app_secrets` : la clé privée ne sort jamais du serveur. Sur iPhone, les notifications ne marchent que depuis l'application installée (iOS 16.4 ou plus récent).

## Application installable

Le site est une PWA (`manifest.webmanifest`, `sw.js`, `icons/`). Un bouton « Installer l'application » apparaît sur l'accueil et dans le profil : invite d'installation sur Android et ordinateur, mode d'emploi pour iPhone (Partager → Sur l'écran d'accueil). Pour un APK Android, il suffit de passer l'adresse du site dans PWABuilder (pwabuilder.com), qui génère un paquet installable.

Les modes piochent dans une banque de questions (table `bank_questions`) remplie par Gemini toutes les heures jusqu'à 600 QCM, 300 vrai ou faux, 150 juste nombre et 100 chronologies. Les réponses restent côté serveur.

## Mise en route

1. **Dépôt GitHub** : crée le dépôt `Quiz-du-Soir`, pousse ces fichiers, puis active GitHub Pages (Settings → Pages → branche `main`, dossier `/`). Le site sera à l'adresse `https://kypsoza.github.io/Quiz-du-Soir/`.
2. **Connexion Google**
   - Google Cloud Console → APIs et services → Identifiants → Créer un ID client OAuth (type « Application Web »).
   - URI de redirection autorisée : `https://xetvslpaacrzajsnoewg.supabase.co/auth/v1/callback`
   - Supabase → Authentication → Sign In / Providers → Google : active-le et colle l'ID client et le secret.
   - Supabase → Authentication → URL Configuration : Site URL `https://kypsoza.github.io/Quiz-du-Soir/` et ajoute la même adresse dans « Redirect URLs ».
3. **Clé Gemini** : récupère une clé sur Google AI Studio, puis Supabase → Edge Functions → Secrets → ajoute `GEMINI_API_KEY`. Tu peux aussi ajouter `GEMINI_MODEL` pour changer de modèle (par défaut `gemini-3.6-flash`).
4. **Premier compte = admin** : connecte-toi le premier sur le site. Ton compte devient automatiquement administrateur et membre, sans code d'invitation.
5. **Premier quiz** : Profil → Administration → Quiz → Générer. Tu peux aussi générer des dates passées pour remplir les archives.
6. **Inviter** : Administration → Inviter des joueurs → Créer un code, puis copie le message (il contient le lien avec le code déjà rempli).

## Sécurité

- Les bonnes réponses ne sont jamais envoyées au navigateur avant que le joueur réponde : elles sont dans une table sans accès direct, et les scores sont calculés par des fonctions SQL côté serveur.
- La clé Gemini reste dans les secrets Supabase.
- Les visiteurs non invités peuvent se connecter avec Google, mais ne voient rien tant qu'ils n'ont pas saisi de code valide.

## Idées pour la suite

Niveaux et titres, jokers (50/50, +15 secondes, double chance, bouclier de série), badges, ligues hebdomadaires, groupes privés, bot Discord qui annonce les quiz, notifications.
