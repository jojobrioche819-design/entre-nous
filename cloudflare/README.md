# ENTRE NOUS — migration Cloudflare

Cette branche est isolée de `main` et de l'archive AppDeploy. Le site d'origine n'est pas modifié.

## Infrastructure réellement créée

- Compte Cloudflare vérifié sur Workers Free (0 $/mois au moment du contrôle).
- Base D1 `entre-nous` créée : `f444ba00-5018-4e8d-95d6-55ef13a21eed`.
- Schéma D1 exécuté et contrôlé via `sqlite_master` : `users`, `sessions`, `rooms`, `room_members`, `app_records`, `invites`, `realtime_events`.
- Configuration Wrangler liée à l'identifiant D1 réel.
- Entrée de build Vite racine ajoutée pour préparer Pages.
- Dépendance Workers Types corrigée vers une version publiée.

## Stockage des photos — choix prudent

R2 Standard est la meilleure option Cloudflare pour les photos : le quota gratuit mensuel officiel est de 10 GB-month, 1 million d'opérations Class A et 10 millions Class B ; la sortie Internet est gratuite. Au-delà des quotas, les dépassements sont facturés à l'usage. Voir https://developers.cloudflare.com/r2/pricing/.

Le compte a été vérifié sans moyen de paiement enregistré. Le bucket R2 n'a donc pas été activé : le tableau de bord présente une activation de facturation à l'usage, et nous ne voulons pas exposer le projet à une dépense sans accord explicite. La stratégie retenue est de préparer un stockage R2 avec :
- compression côté navigateur avant envoi ;
- limite stricte de taille par photo ;
- refus des nouveaux téléversements si le plafond de stockage gratuit configuré est atteint ;
- compteur de stockage et opérations, sans suppression automatique des souvenirs ;
- aucun plan payant ni stockage Images payant.

Ce choix donne un stockage gratuit tant que les quotas sont respectés, mais ne constitue pas une promesse de stockage illimité. Le bucket et son binding restent désactivés tant que le risque de facturation n'est pas accepté.

## État du portage applicatif

- La fonction Pages API contient un début d'authentification locale (inscription, connexion, session et déconnexion).
- Le contrôle de santé D1 est présent.
- Les routes métier renvoient volontairement 501 tant que leur implémentation complète et leurs permissions n'ont pas été portées. Aucun faux succès n'est renvoyé.
- Le frontend utilise encore `@appdeploy/client` dans `App.tsx` et `Grimoire.tsx` : le client local et l'interface d'inscription/connexion restent à réaliser.
- Les routes métier de `archive/appdeploy/backend/index.ts` restent à porter vers D1.
- Les photos et le temps réel ne sont pas encore opérationnels sur Cloudflare.

## Étapes restantes

1. Remplacer `@appdeploy/client` par un client HTTP local, avec une vraie interface de création de compte et connexion.
2. Porter les routes métier une par une avec contrôles d'accès par membre du salon.
3. Préparer le téléversement privé des photos et le service de lecture sécurisé via R2 si son activation est validée.
4. Remplacer les notifications AppDeploy par une synchronisation Cloudflare (polling sécurisé d'abord, WebSockets ensuite si utile).
5. Vérifier si AppDeploy permet un export complet des comptes, salons, publications et médias ; l'archive du code ne contient pas les données live.
6. Ajouter des tests de build, authentification, accès croisés, invitations, persistance et médias.
7. Déployer Pages en préproduction, tester sur mobile, puis seulement préparer une bascule.

## Déploiement et règle de bascule

Le frontend Vite source est sous `archive/appdeploy`. Le script racine prépare le build, mais le build n'est pas encore validé : les imports AppDeploy doivent d'abord être remplacés. Aucun déploiement public n'est déclaré prêt.

Ne pas remplacer le lien public AppDeploy, ne pas supprimer l'ancien service et ne pas annoncer le transfert des données avant validation du nouveau site et comparaison des données migrées.
