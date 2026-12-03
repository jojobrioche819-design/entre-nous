# ENTRE NOUS — migration Cloudflare

Cette branche est isolée de `main` et de l'archive AppDeploy. Le site d'origine n'est pas modifié.

## Infrastructure réellement créée

- Compte Cloudflare vérifié sur Workers Free (0 $/mois au moment du contrôle).
- Base D1 `entre-nous` créée : `f444ba00-5018-4e8d-95d6-55ef13a21eed`.
- Schéma D1 exécuté et contrôlé : `users`, `sessions`, `rooms`, `room_members`, `app_records`, `invites`, `realtime_events`.
- Configuration Wrangler liée à l'identifiant D1 réel.
- Client frontend local ajouté pour remplacer les appels `@appdeploy/client` dans l'application et le Grimoire.
- Workflow GitHub Actions de compilation ajouté.

## Fonctionnalités portées vers l'API D1

- Inscription, connexion, session persistante et déconnexion par jeton.
- Contrôle de santé de la base.
- Création, liste et chargement des salons avec membres et publications.
- Création et résolution des invitations, adhésion et départ d'un salon.
- Publications, réactions et commentaires (avec contrôle d'appartenance et suppression réservée à l'auteur).
- Liens, lettres scellées et musée de souvenirs.
- Missions secrètes et rôles secrets individuels.
- Missions duo et attribution de partenaires.
- Votes de groupe, prédictions et révélation.
- Murmures anonymes, propositions de devinette et révélation après les réponses.
- Compatibilité des routes de souscription ; la synchronisation est assurée par actualisation périodique côté client, pas par WebSocket.

Les enregistrements métier sont conservés en JSON dans `app_records` avec une clé de type et une clé d'identifiant. Cela facilite le portage des structures AppDeploy, mais une validation fonctionnelle complète et des tests d'accès entre utilisateurs restent nécessaires.

## Limites non portées / bloquées

- Les téléversements et URLs privées de photos restent bloqués tant qu'un stockage objet n'est pas activé. Ne pas placer les images en base64 dans D1.
- R2 n'a pas été activé : le tableau de bord présente une activation de facturation à l'usage et aucun accord explicite n'a été donné. Aucun bucket n'est créé.
- Le temps réel WebSocket AppDeploy n'est pas porté ; le client s'appuie sur l'actualisation périodique existante.
- Les données live AppDeploy (comptes, salons, messages, médias) ne sont pas présentes dans l'archive du code. Elles devront être exportées/importées séparément si AppDeploy le permet.
- La connexion Cloudflare n'est pas un remplacement transparent de l'ancien SSO : les utilisateurs devront créer un compte local, sauf si un export/import fiable des identités est disponible.
- Les routes d'abonnement temps réel ne font qu'accepter la compatibilité ; aucune connexion persistante n'est créée.

## Stockage des photos — choix prudent

R2 Standard est la meilleure option Cloudflare pour les photos : le quota gratuit mensuel officiel est de 10 GB-month, 1 million d'opérations Class A et 10 millions Class B ; la sortie Internet est gratuite. Les dépassements sont facturés à l'usage. Documentation : https://developers.cloudflare.com/r2/pricing/.

Le bucket reste désactivé tant que l'activation de la facturation à l'usage n'est pas explicitement autorisée. La future implémentation devra compresser côté navigateur, limiter la taille des fichiers, plafonner le stockage configuré, compter les opérations et refuser les nouveaux envois au plafond sans supprimer les souvenirs existants. Ce quota n'est pas illimité.

## Build et déploiement

- Un workflow GitHub Actions exécute `npm install` puis `npm run build` sur la branche de migration.
- Les premiers workflows ont validé le build Vite après remplacement des imports AppDeploy dans le frontend.
- Les routes API nouvellement portées font l'objet d'une compilation continue ; une compilation réussie ne remplace pas les tests fonctionnels D1.
- Aucun déploiement public Cloudflare Pages n'a été effectué.
- Aucun changement n'a été fait sur le site AppDeploy actuel.

## Étapes restantes avant toute bascule

1. Vérifier la compilation du dernier commit et ajouter des tests fonctionnels sur une base de préproduction.
2. Tester inscription, connexion, créations de salons, invitations, départ, toutes les activités, permissions et persistance sur plusieurs comptes.
3. Finaliser une vraie interface de connexion/inscription (le client actuel utilise encore des boîtes de dialogue temporaires).
4. Décider séparément du stockage photo gratuit et de son risque de facturation ; sans accord, conserver la fonction photo sur l'ancien site.
5. Examiner les possibilités d'export des données AppDeploy et préparer une migration contrôlée des données live.
6. Déployer Pages uniquement en préproduction et comparer avec l'application actuelle sur mobile.

**Règle de bascule :** ne pas remplacer le lien public AppDeploy, ne pas supprimer l'ancien service et ne pas annoncer le transfert des données avant validation fonctionnelle et comparaison des données migrées.
