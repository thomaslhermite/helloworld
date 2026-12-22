# Habitudes

App web pour iPhone : compter (cafés, verres d'eau) et mesurer (minutes, km) ses habitudes.
Elle s'installe sur l'écran d'accueil, fonctionne hors ligne et n'exige aucun compte.

## Mettre en ligne (GitHub Pages)

1. Dans le dépôt GitHub : **Settings > Pages**.
2. **Source** : *Deploy from a branch*. Choisir la branche et le dossier **/docs**, puis **Save**.
3. Après une minute ou deux, l'app est sur `https://thomaslhermite.github.io/helloworld/`.

## Installer sur l'iPhone

Ouvrir le lien dans **Safari**, bouton **Partager**, puis **Sur l'écran d'accueil**.
À faire avant de saisir des données : l'app installée a son propre stockage.

## Partager

Onglet **Compte > Envoyer le lien**. Chaque personne a ses habitudes et ses saisies, séparées des vôtres.

## Activer la connexion (facultatif)

Elle sert à retrouver ses données sur un autre appareil. Il faut un projet [Supabase](https://supabase.com).

1. Créer un projet, puis exécuter `supabase/schema.sql` dans **SQL Editor**.
2. Dans les réglages d'URL de **Authentication**, mettre l'adresse de l'app comme **Site URL**.
3. Copier l'URL du projet et la clé **publishable** (ou **anon**) dans `docs/config.js`.
   Jamais la clé **secret** / **service_role**.

Chacun crée son compte dans l'app. La base n'autorise l'accès qu'à ses propres données ;
l'administrateur du projet Supabase peut, lui, tout consulter.
L'app ne propose pas encore de réinitialiser un mot de passe oublié.

## Développement

`npm start` lance l'app sur http://localhost:8080, `npm test` lance les tests. Aucune dépendance.

| Fichier | Rôle |
|---|---|
| `docs/core.js` | dates, objectifs, statistiques, fusion |
| `docs/sync.js` | compte et synchronisation |
| `docs/app.js` | interface |
| `docs/sw.js` | hors ligne (y ajouter tout nouveau fichier) |
