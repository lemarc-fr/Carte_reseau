import { Client } from 'pg';

// Copie l'historique de production d'une base à l'autre (serveur -> base Prisma de Vercel).
//   SOURCE_DATABASE_URL  base lue, en lecture seule
//   TARGET_DATABASE_URL  base complétée ; à défaut EXTERNAL_DATABASE_URL (vercel env run)
// Usage : npm run db:copy-history          (simulation : compte, n'écrit rien)
//         npm run db:copy-history -- --go  (copie)
// Relançable : une copie interrompue reprend sans doublon.
//   relevés journaliers : la source fait foi (jours entiers, déjà résumés)
//   relevés horaires    : ceux de la cible sont gardés, seuls les manquants sont ajoutés

const GO = process.argv.includes('--go');
const BATCH = 5000; // un lot = une opération facturée par Prisma Postgres

type Column = [name: string, type: string];
type Row = Record<string, string | number | null>;

interface Table {
  name: 'production_readings' | 'aggregate_readings';
  id: 'eic_code' | 'series';
  columns: Column[];
}

// Dates transmises en texte : colonnes TIMESTAMP sans fuseau, à ne pas convertir
const COMMON: Column[] = [
  ['start_date', 'timestamp'],
  ['granularity', '"Granularity"'],
  ['value', 'float8'],
  ['updated_date', 'timestamp'],
];
const TABLES: Table[] = [
  { name: 'aggregate_readings', id: 'series', columns: [['series', 'text'], ...COMMON] },
  {
    name: 'production_readings',
    id: 'eic_code',
    columns: [['eic_code', 'text'], ['name', 'text'], ['production_type', 'text'], ...COMMON],
  },
];

function address(url: string): string {
  const { hostname, port, pathname } = new URL(url);
  return `${hostname}:${port || 5432}${pathname}`;
}

async function count(db: Client, table: string): Promise<string> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n, min(start_date)::date::text AS a, max(start_date)::date::text AS b FROM ${table}`
  );
  return `${rows[0].n} (${rows[0].a ?? '-'} → ${rows[0].b ?? '-'})`;
}

/** INSERT d'un lot, colonnes passées en tableaux de texte. Renvoie le nombre de lignes écrites. */
async function insertRows(target: Client, table: string, columns: Column[], rows: Row[], suffix: string): Promise<number> {
  if (!rows.length) return 0;
  const names = columns.map(([name]) => name).join(', ');
  const result = await target.query(
    `INSERT INTO ${table} AS t (${names})
     SELECT ${columns.map(([name, type]) => `r.${name}::${type}`).join(', ')}
     FROM unnest(${columns.map((_, i) => `$${i + 1}::text[]`).join(', ')}) AS r(${names})
     ${suffix}`,
    columns.map(([name]) => rows.map((row) => (row[name] === null ? null : String(row[name]))))
  );
  return result.rowCount ?? 0;
}

/** Groupes créés par l'ingestion, absents de la cible ; rattachés si leur centrale y existe. */
async function copyUnits(source: Client, target: Client): Promise<void> {
  const known = new Set((await target.query('SELECT eic_code FROM units')).rows.map((r) => r.eic_code));
  const plants = new Set((await target.query('SELECT id FROM plants')).rows.map((r) => r.id));
  const { rows } = await source.query(
    `SELECT eic_code, name, production_type, country, plant_id, capacity_mw,
            commissioning_date::text, updated_at::text FROM units`
  );
  const missing: Row[] = rows
    .filter((r) => !known.has(r.eic_code))
    .map((r) => ({ ...r, plant_id: plants.has(r.plant_id) ? r.plant_id : null }));
  console.log(`groupes : ${missing.length} absent(s) de la cible`);
  if (!GO) return;
  const columns: Column[] = [
    ['eic_code', 'text'],
    ['name', 'text'],
    ['production_type', 'text'],
    ['country', 'text'],
    ['plant_id', 'text'],
    ['capacity_mw', 'float8'],
    ['commissioning_date', 'date'],
    ['updated_at', 'timestamp'],
  ];
  await insertRows(target, 'units', columns, missing, 'ON CONFLICT DO NOTHING');
}

/**
 * Jours publiés en entier : seulement ceux d'avant les données de la cible. Au-delà, elle peut
 * avoir des relevés provisoires qu'elle doit encore remplacer elle-même.
 */
async function copyMarks(source: Client, target: Client): Promise<void> {
  const { rows: first } = await target.query('SELECT min(start_date)::date::text AS day FROM production_readings');
  const day: string | null = first[0].day;
  const { rows } = await source.query('SELECT source, day FROM ingested_days WHERE $1::text IS NULL OR day < $1', [day]);
  console.log(`jours complets : ${rows.length} à reprendre${day ? ` (avant le ${day})` : ''}`);
  if (!GO) return;
  await insertRows(target, 'ingested_days', [['source', 'text'], ['day', 'text']], rows, 'ON CONFLICT DO NOTHING');
}

async function copyReadings(source: Client, target: Client, { name, id, columns }: Table): Promise<void> {
  const select = columns.map(([c]) => (c === 'value' ? c : `${c}::text`)).join(', ');
  let after: Row | undefined;
  let read = 0;
  let written = 0;
  for (;;) {
    const { rows }: { rows: Row[] } = await source.query(
      `SELECT ${select} FROM ${name} s
       ${after ? `WHERE (s.${id}, s.start_date, s.granularity) > ($1, $2::timestamp, $3::"Granularity")` : ''}
       ORDER BY s.${id}, s.start_date, s.granularity LIMIT ${BATCH}`,
      after ? [after[id], after.start_date, after.granularity] : []
    );
    written += await insertRows(
      target,
      name,
      columns,
      rows,
      `ON CONFLICT (${id}, start_date, granularity) DO UPDATE
         SET value = EXCLUDED.value, updated_date = EXCLUDED.updated_date
         WHERE t.granularity = 'DAY' AND t.value IS DISTINCT FROM EXCLUDED.value`
    );
    read += rows.length;
    if (rows.length < BATCH) break;
    after = rows[rows.length - 1];
    if (read % (20 * BATCH) === 0) console.log(`  ${name} : ${read} lignes lues, ${written} écrites`);
  }
  // Heures isolées d'un jour déjà résumé : le sous-échantillonnage écraserait la moyenne du
  // jour entier par la leur
  const { rowCount } = await target.query(
    `DELETE FROM ${name} h USING ${name} d
     WHERE h.granularity = 'HOUR' AND d.granularity = 'DAY'
       AND d.${id} = h.${id} AND d.start_date = date_trunc('day', h.start_date)`
  );
  console.log(`${name} : ${read} lignes lues, ${written} écrites, ${rowCount} heure(s) déjà résumée(s) retirée(s)`);
}

async function main() {
  const sourceUrl = process.env.SOURCE_DATABASE_URL;
  const targetUrl = process.env.TARGET_DATABASE_URL || process.env.EXTERNAL_DATABASE_URL;
  if (!sourceUrl || !targetUrl) throw new Error('Définir SOURCE_DATABASE_URL et TARGET_DATABASE_URL');
  if (address(sourceUrl) === address(targetUrl)) throw new Error('Source et cible identiques');
  console.log(`${address(sourceUrl)} → ${address(targetUrl)}${GO ? '' : '  (simulation, --go pour copier)'}`);

  const source = new Client({ connectionString: sourceUrl });
  const target = new Client({ connectionString: targetUrl });
  try {
    await Promise.all([source.connect(), target.connect()]);
    // Transactions en lecture seule ; pour la source, même instantané du début à la fin
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (!GO) await target.query('BEGIN READ ONLY');

    for (const { name } of TABLES) {
      console.log(`${name} : source ${await count(source, name)}, cible ${await count(target, name)}`);
    }
    await copyUnits(source, target);
    await copyMarks(source, target); // avant les relevés, qui avancent le début des données de la cible
    if (!GO) return;
    for (const table of TABLES) await copyReadings(source, target, table);
    for (const { name } of TABLES) console.log(`${name} : cible ${await count(target, name)}`);
  } finally {
    await Promise.allSettled([source.query('ROLLBACK'), GO ? null : target.query('ROLLBACK')]);
    await Promise.allSettled([source.end(), target.end()]);
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
