# Quiz du Soir

Un quiz de culture générale de 10 questions, généré chaque jour par Gemini et ouvert à 19h (heure de Paris). L'accès se fait sur invitation, avec un compte Google.

- **Site** : HTML/CSS/JS sans framework ni étape de build, hébergé sur GitHub Pages.
- **Base de données et connexion** : Supabase (projet `quiz-du-soir`, région Paris).
- **Génération** : fonction Supabase `generate-quiz` (Gemini), lancée par `pg_cron` à 03h, 12h et 17h UTC.

## Structure

```
index.html                     page unique de l'application
css/style.css                  thème sombre (par défaut) et clair
js/config.js                   URL et clé publique Supabase
js/app.js                      toute l'application (routes, jeu, classements, admin)
icon.svg                       icône
supabase/migrations/           schéma SQL et planification
supabase/functions/generate-quiz/index.ts   génération par Gemini
```

## Règles du jeu

- 10 questions à choix multiple (2 de maths du quotidien et 8 des autres thèmes).
- Chrono de 20 secondes par question. Une bonne réponse rapporte 100 points, plus un bonus de rapidité de 0 à 100 points. Après le chrono, une bonne réponse rapporte encore 100 points.
- Le chrono est mesuré par le serveur : recharger la page ne le remet pas à zéro.
- Un quiz compte « à l'heure » pendant 24 h après sa publication. Au-delà, c'est un rattrapage : il ne compte pas dans le classement du jour et compte à 50 % au classement général.
- Classements : du soir, de la semaine (du lundi au dimanche) et général.
- La série compte les quiz consécutifs joués à l'heure.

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

## Idées pour la V2

Niveaux et titres, jokers (50/50, +15 secondes, double chance, bouclier de série), badges, ligues hebdomadaires, groupes privés, duels, bot Discord qui annonce le quiz à 19h, notifications.
