# 50-50 Family

App web pour iPhone : habitudes à compter ou à mesurer, anecdotes et tâches du couple.
Elle s'installe sur l'écran d'accueil et fonctionne hors ligne. Le compte est facultatif : il sert
à retrouver ses données ailleurs et à partager avec son ou sa partenaire. Un couple = deux comptes au plus,
et chaque couple a son espace, invisible pour les autres.

L'app et les données sont hébergées sur votre compte Cloudflare.

## Mettre en ligne sur Cloudflare

Sans rien installer, depuis https://dash.cloudflare.com :

1. **Workers & Pages > Create**, puis importer un dépôt Git et choisir `helloworld`.
2. Garder le nom technique **habitudes** : le changer créerait une nouvelle base, vide (il doit être le même que dans `wrangler.jsonc`), la commande de
   déploiement `npx wrangler deploy`, et choisir comme branche de production celle qui contient ce code.
3. Déployer. L'app est à l'adresse `https://habitudes.<votre-sous-domaine>.workers.dev`.
4. **Créer votre compte dans l'app tout de suite** : le premier compte est libre, les suivants
   demandent une invitation. Ce premier compte peut inviter d'autres couples (**Roue > Inviter un couple**).

La base de données est créée automatiquement. Ou, depuis un ordinateur : `npm install`, puis `npm run deploy`.
Si l'envoi des fichiers est refusé (« Asset upload failed », par exemple derrière un proxy qui impose
son jeton), `npm run deploy:embed` met à jour le même service avec les fichiers intégrés.

## Installer sur l'iPhone

Ouvrir l'adresse dans **Safari**, **Partager > Sur l'écran d'accueil**, puis ouvrir l'app depuis l'icône.

## Compte et réglages

La roue en haut à droite ouvre le compte, les invitations et la sauvegarde.

**Notifications**, à activer sur chaque téléphone (iOS 16.4, app installée) : une par action urgente le matin (8 h), le curseur le soir (21 h), et les petits mots dès leur envoi (sauf entre 22 h et 8 h) ;
interrupteurs et heures réglables, heure de Paris. Elles s'arrêtent à la déconnexion. La clé d'envoi est créée par le serveur dans sa base.

## Réinitialiser l'historique

Dans les réglages, une fois les deux comptes reliés : l'un demande, l'autre accepte ou refuse sur son accueil (7 jours pour répondre). Sont effacés les saisies des
habitudes partagées, les points, la courbe, les séries, les défis, les petits mots et les repas passés ; restent les habitudes, les suivis Perso, les tâches, les anecdotes et les repas à venir.
Une copie reste 7 jours dans la base. Pour la remettre : `npx wrangler deploy --var RESTORE_WIPE:<numéro affiché dans les réglages>`, ouvrir l'app, puis redéployer sans cette option.

## Accueil

- **Urgent** : les tâches marquées **Urgente**, jusqu'à leur suppression.
- **Avancement** : trois anneaux, un par fréquence. « 7 jours (Hebdo) 66% 2/3 » = 2 habitudes hebdomadaires sur 3 ont atteint
  leur objectif ces 7 derniers jours. Les objectifs « au plus » n'y sont pas. Glisser à gauche ou à droite change de jour.
  En couple, l'anneau du jour ne compte que les tâches communes, comme la flamme : le trait marque les 80 % à atteindre.
- **Qui a fait quoi** : les points de chacun en 7 jours sur les habitudes récurrentes partagées. Chaque fois rapporte la
  complexité de l'habitude : Facile 1, Moyen 3, Difficile 5, Très difficile 8. Le curseur penche vers la personne qui a
  le plus de points. Changer la complexité recalcule aussi les jours passés.

Sous le curseur, sa courbe sur deux mois glissants. Le serveur enregistre l'état du curseur chaque nuit à minuit, heure de Paris. Corriger un jour
passé ajuste les 7 soirs qui le comptent, ainsi que les séries ; supprimer une tâche ou changer sa complexité ne change pas les soirs enregistrés.
Pour tout recalculer sur deux mois, publier une fois avec `--var RECALC_CURVE:<numéro jamais utilisé>` (l'ancienne courbe est copiée ; le même numéro en négatif la remet), puis sans. La première fois, les soirs passés sont recalculés à partir des saisies. Délier les comptes efface la courbe.

En haut, les **séries** du couple. 🔥 La flamme : jours d'affilée avec au moins 80 % des tâches quotidiennes communes faites ; deux jokers par
mois civil sauvent chacun un jour manqué. ⚖️ La série 50-50 : soirs d'affilée où le curseur est entre 40 et 60 à minuit.

Toucher un anneau montre ce qui est fait et ce qui reste à faire, avec l'ancienneté, la complexité et la pastille de chaque tâche, en lecture seule ; toucher le curseur, les points de chacun par habitude.

## Défis

Sur l'accueil, une fois les deux comptes reliés. On lance un défi pour une semaine, un mois, un trimestre ou jusqu'à une autre date, avec un maximum de 1 à 8 points ; l'autre répond
« Je relève » ou « Je relève pas », puis « C'est fait ». La personne qui l'a lancé donne la note, de 0 au maximum : les points comptent
dans le curseur à partir de ce jour-là. Passé l'échéance, elle peut noter sans attendre. L'application n'envoie pas de notification.

## Plus de points, exceptionnellement

Appui long sur une tâche commune faite aujourd'hui ou hier : « Demander plus de points », avec un niveau au-dessus (jusqu'à Exceptionnel, 13 points) et un mot facultatif.
L'autre accepte ou refuse sur son accueil, pendant 7 jours. Le supplément compte une fois, au jour de la tâche ; les soirs déjà enregistrés dans la courbe ne changent pas.
Le serveur n'accepte l'accord que de l'autre compte.

## Le petit mot

Sur l'accueil, un champ libre (200 caractères) et des émoticônes à ajouter au texte. L'autre reçoit une notification avec le texte, puis garde le mot sur son accueil jusqu'à ce qu'il le ferme.
La notification part 15 secondes après l'envoi, le temps d'annuler. Sans effet sur les points, la flamme ou les statistiques.

## Habitudes

L'onglet **Habitudes** sert à tout : **+** et **−** pour saisir, **Nouvelle habitude** en bas de liste pour en créer une.
Un point de couleur indique où en est l'objectif : **vert** c'est fait, **orange** à faire sur la période en cours,
**rouge** la période précédente a été manquée et ce n'est toujours pas fait (ou le maximum est dépassé).
Les habitudes récurrentes sont des tuiles : **toucher** note l'habitude, un **appui long** ouvre un menu : c'est fait, pas
nécessaire (aujourd'hui, cette semaine…), statistiques (rythme, calendrier, à deux), détail et réglages
(toucher une tuile déjà faite ne fait rien, pour ne pas la compter deux fois).
L'étiquette donne la fréquence (1, 7, 30 ou 90 jours) ; en bas, les jours écoulés depuis la dernière fois, par l'un ou l'autre,
et les points que vaut la tâche dans le curseur (rien pour une habitude perso).
La pastille d'une tuile anticipe, d'après les jours écoulés depuis la dernière fois : verte, orange à partir de 70 % du délai, rouge à partir
de 85 % (hebdo : 5 puis 6 jours ; mensuel : 21 puis 26 ; trimestre : 63 puis 77 ; quotidien : hier, puis avant). Les groupes et les compteurs
des catégories la suivent ; les anneaux et les séries de l'accueil n'en dépendent pas. Une tuile verte ne se note plus qu'avec le menu.
Une tâche « pas nécessaire » prend un rond vide, pour les deux et pour sa période seulement : elle ne donne pas de points et sort du compte
des anneaux et de la flamme. La toucher la note quand même.
Quand l'objectif est atteint, l'icône de l'habitude explose en étoiles et en cœurs (version calme si l'iPhone est réglé sur
« Réduire les animations »).
Chaque catégorie, et « Tous » affiché à l'ouverture, montre ce qui reste à faire (les retards d'abord), puis ce qui est fait. Le champ de filtre cherche dans
toutes les catégories et parmi les raccourcis, sans tenir compte des accents. Les habitudes sont rangées par **catégorie** : balayer sur les côtés ou toucher un nom pour en changer. Au départ, chacune est rangée
d'après son nom ; la catégorie se change dans le réglage de l'habitude. **Roue > Gérer les catégories** permet d'en ajouter, renommer,
déplacer ou supprimer, pour le couple. Deux types : tâche **récurrente** (tuile, points, compteur commun) ou **suivi personnel**.
Quatre fréquences : quotidienne, hebdomadaire, mensuelle ou trimestrielle (comptée dans l'anneau « 30 jours », mais sur 90 jours).
Toucher une habitude ouvre son historique et ses réglages (modifier, déplacer, supprimer ; archiver se trouve dans « Modifier »).
Seule la personne qui a créé une habitude peut la modifier ou la supprimer.
Pour une habitude partagée, **Qui a fait quoi** indique la personne, le jour et la quantité.

## Partager des habitudes

1. **Roue > Inviter mon/ma partenaire** : la personne crée son compte avec le code (une seule utilisation, 7 jours),
   ou l'entre dans **J'ai reçu un code** si elle a déjà un compte. **Délier nos comptes** les sépare.
2. Dans le réglage d'une habitude, cocher **Partager avec mon/ma partenaire**.

Chacun fait ses propres saisies. Pour une tâche **récurrente**, le compteur d'une habitude partagée est commun :
dès que l'un l'a fait, c'est fait pour le couple. L'autre peut la faire aussi et gagner ses points ; une tâche quotidienne, une fois chacun par jour.
Pour une habitude partagée, les membres voient les totaux par jour des autres.
Ce qui n'est pas partagé n'est jamais envoyé aux autres membres.

## Repas

Onglet **Repas**, commun au couple : les 5 prochains soirs, les midis ajoutés à la demande et les derniers repas, avec qui prépare.
Les trois traits d'un repas à venir le font glisser vers un autre moment ; si la place est prise, les deux repas s'échangent.
À 14 h pour le midi et à 21 h pour le soir, un repas prévu devient un repas mangé et coche la tâche **Préparer le repas** de qui l'a préparé.
Noter le repas et toucher la tuile le même jour ne compte pas deux fois. Tout l'historique est conservé.
Chacun met son cœur sur un repas mangé. Un plat aimé, pas refait depuis 30 jours ni déjà prévu, revient dans « À refaire ? ».

Toucher un repas à venir montre ses ingrédients de base : « J'ai » ou « Il manque ». Ce qui manque va dans **Courses**, liste commune à cocher, où l'on peut aussi
ajouter des articles. Les plats courants sont dans `docs/recettes.js` ; pour les autres, les ingrédients saisis une fois sont retenus pour le couple.

## Anecdotes

Onglet **Anecdotes** : dicter ou écrire un moment, et choisir de le partager ou non (partagé par défaut).
**Consulter la dernière semaine** montre une carte par anecdote : balayer à gauche la garde et vote pour elle,
à droite la supprime. L'anecdote d'un autre membre est seulement masquée chez vous.

## À faire

Même principe : balayer à gauche conserve la tâche, à droite la supprime. Une tâche partagée (par défaut)
est commune : chaque membre peut la modifier ou la supprimer pour tout le foyer.

## À savoir

- Sur iPhone, la dictée utilise le micro du clavier : celle de Safari ne marche qu'une fois par ouverture
  de l'app. Sur un autre appareil, un bouton **Dicter** utilise la reconnaissance vocale du navigateur.
- Le titulaire du compte Cloudflare peut techniquement consulter toute la base.
- Un mot de passe oublié se remplace avec le **code de secours** affiché à la création du compte. Sans ce code, le compte est perdu.
- `docs/confidentialite.html` est un modèle : à compléter (nom, contact) avant d'ouvrir l'app au public.
- **Roue > Exporter** enregistre une copie de ses données.

## Développement

`npm install`, puis `npm start` (app et serveur en local) et `npm test`.

| Fichier | Rôle |
|---|---|
| `docs/core.js` | dates, objectifs, statistiques, fusion |
| `docs/app.js`, `docs/sync.js` | interface, appels au serveur |
| `docs/speech.js` | dictée |
| `docs/sw.js` | hors ligne (y ajouter tout nouveau fichier) |
| `src/worker.js` | comptes, base de données, partage |
| `scripts/embed.mjs` | variante de déploiement, fichiers intégrés |
