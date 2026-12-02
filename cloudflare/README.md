# ENTRE NOUS — migration Cloudflare

Cette branche est isolée de `main` et de l'archive AppDeploy. Le site d'origine n'est pas modifié.

## Ce qui est posé dans cette première étape

- Schéma D1 initial : comptes, sessions, salons, membres, invitations, stockage de transition des enregistrements et événements.
- Liaison prévue au bucket R2 pour les photos.
- Fonction Pages/Worker : contrôle de santé D1, inscription, connexion, session et déconnexion.
- Les anciennes routes métier ne renvoient volontairement pas de faux succès : elles répondent 501 tant que leur portage complet et leurs contrôles d'accès ne sont pas réalisés.

## Dépendances restantes

1. Remplacer `@appdeploy/client` dans React par un client HTTP local et un flux d'authentification compatible.
2. Porter toutes les routes métier de `archive/appdeploy/backend/index.ts` et remplacer les opérations SDK par D1.
3. Porter l'upload et la lecture des photos vers R2 avec URLs signées ou proxy authentifié.
4. Remplacer les notifications AppDeploy par Durable Objects / WebSockets ou une solution de synchronisation adaptée.
5. Exporter les enregistrements et médias depuis AppDeploy, puis importer et vérifier les données.
6. Ajouter les tests d'intégration, confidentialité, multi-comptes et persistance.

## Mise en place Cloudflare — à ne pas lancer avant validation du plan gratuit

Le fichier `wrangler.toml` est un modèle. Il contient un identifiant D1 fictif à remplacer après création vérifiée de la base. La création des ressources doit être faite uniquement après confirmation explicite de l'offre sans frais et des quotas applicables. Aucun secret ni identifiant de compte ne doit être commité.

## Déploiement

Le frontend Vite actuel se trouve sous `archive/appdeploy`. Il doit être rendu autonome avant de configurer le dossier de sortie Pages. La configuration actuelle est donc un point de départ d'infrastructure, pas un site prêt à basculer.

## Règle de bascule

Ne pas remplacer le lien public AppDeploy, ne pas supprimer l'ancien service et ne pas annoncer le transfert des données avant validation du nouveau site et comparaison des données migrées.
