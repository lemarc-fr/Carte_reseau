import { NextRequest, NextResponse } from 'next/server';
import { downsampleOldHourlyData } from '@/lib/downsample';
import { syncCountries } from '@/lib/power/ingest';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // maximum du plan Hobby ; une synchronisation coupée reprend au passage suivant

// Pays synchronisés ensemble, quelques-uns à la fois
const EUROPE_CONCURRENCY = 8;
const MAIN_COUNTRIES = ['FR', 'GB'];

// Tâches planifiées de Vercel (vercel.json), à la place des minuteurs de instrumentation.ts
const JOBS: Record<string, () => Promise<unknown>> = {
  principal: () => syncCountries((c) => MAIN_COUNTRIES.includes(c.code), MAIN_COUNTRIES.length),
  europe: () => syncCountries((c) => !MAIN_COUNTRIES.includes(c.code), EUROPE_CONCURRENCY),
  resume: () => downsampleOldHourlyData(),
};

// GET /api/cron/<lot>, réservé au planificateur : Authorization: Bearer <CRON_SECRET>
export async function GET(req: NextRequest, { params }: { params: Promise<{ lot: string }> }) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  }
  const { lot } = await params;
  if (!Object.hasOwn(JOBS, lot)) return NextResponse.json({ error: 'Lot inconnu' }, { status: 404 });
  try {
    const result = await JOBS[lot]();
    console.log(`[cron] ${lot} terminé :`, result);
    return NextResponse.json({ lot, result });
  } catch (err) {
    console.error(`[cron] ${lot} échoué :`, err);
    return NextResponse.json({ error: 'Tâche échouée' }, { status: 500 });
  }
}
