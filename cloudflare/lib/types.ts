import type { D1Database, R2Bucket } from "@cloudflare/workers-types";

// Environnement d'exécution Cloudflare Pages : base D1 et bucket R2 (photos).
export interface Env {
  DB: D1Database;
  PHOTOS?: R2Bucket;
  APP_ENV?: string;
}

// Utilisateur authentifié, tel que renvoyé par currentUser.
export interface CurrentUser {
  id: string;
  email: string;
  name: string;
}
