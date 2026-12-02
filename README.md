# ENTRE NOUS

Application de jeu social et d'archipel interactif.

## Sauvegarde du code source

Une copie fidèle du code actuellement hébergé sur AppDeploy a été archivée dans la branche :

`archive/appdeploy-source-2026-12-02`

[Voir l'archive complète](https://github.com/jojobrioche819-design/entre-nous/tree/archive/appdeploy-source-2026-12-02/archive/appdeploy)

## État de la migration

Cette archive conserve le frontend, le backend, les styles, les tests et la configuration d'origine. Le code utilise encore les SDK propriétaires AppDeploy (`@appdeploy/client` et `@appdeploy/sdk`) : il ne peut donc pas être déployé tel quel sur un autre hébergeur.

La migration vers Cloudflare doit remplacer l'authentification, l'API, la base de données, les photos et le temps réel, puis exporter les données de l'application d'origine avant la bascule.

L'application AppDeploy d'origine doit rester en ligne jusqu'à ce que la nouvelle version et les données aient été vérifiées.
