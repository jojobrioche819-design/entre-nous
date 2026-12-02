# ENTRE NOUS — archive source AppDeploy

Cette branche contient une copie du code source de l'application AppDeploy au 2 décembre 2026.

- Source originale : https://entre-nous-ps16d4.v2.appdeploy.ai/
- Application ID : entre-nous-ps16d4
- Fichiers archivés sous `archive/appdeploy/`.

## Important

Cette archive est une sauvegarde fidèle du code source, pas encore une version autonome déployable.
Le frontend importe `@appdeploy/client` et le backend importe `@appdeploy/sdk`. Ces dépendances sont propres à AppDeploy et doivent être remplacées avant tout déploiement externe.

La migration doit préserver les fonctions existantes : comptes et identité des membres, groupes/invitations, publications, réactions/commentaires, photos, votes, missions, secrets, grimoire, lettres privées, musée, progression des îles et synchronisation en direct.

Cible envisagée : Cloudflare Pages/Workers + D1 + R2, sur les offres gratuites permanentes (avec quotas d'utilisation). Il faut réécrire l'authentification, l'API, les accès aux données, le stockage photo et le temps réel.

Les données actuellement hébergées dans AppDeploy ne sont pas incluses dans cette archive de code. Elles devront être exportées depuis l'application d'origine avant la bascule. Ne pas supprimer ni désactiver l'application AppDeploy tant que la migration et la vérification des données ne sont pas terminées.
