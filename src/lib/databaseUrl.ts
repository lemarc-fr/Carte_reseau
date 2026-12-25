/**
 * URL PostgreSQL : DATABASE_URL (serveur, local) ou, sur Vercel, celle de la base Prisma
 * Postgres rattachée au projet, dont les variables portent le préfixe EXTERNAL_.
 * `pooled` : connexions mutualisées (fonctions) ; sinon connexion directe (migrations).
 */
export function databaseUrl({ pooled = true } = {}): string | undefined {
  const { DATABASE_URL, EXTERNAL_DATABASE_URL, EXTERNAL_DATABASE_URL_POOLED } = process.env;
  const attached = pooled ? EXTERNAL_DATABASE_URL_POOLED || EXTERNAL_DATABASE_URL : EXTERNAL_DATABASE_URL;
  return DATABASE_URL?.trim() || attached;
}
