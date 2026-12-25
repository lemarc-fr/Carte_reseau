export async function register() {
  // Vercel : pas de serveur permanent, tâches planifiées de vercel.json (api/cron) à la place
  if (process.env.NEXT_RUNTIME === 'nodejs' && !process.env.VERCEL) {
    const { startWindRefresh } = await import('./lib/wind/cache');
    startWindRefresh();
    const { startDownSampleRefresh } = await import('./lib/downsample');
    startDownSampleRefresh();
    const { startProductionRefresh } = await import('./lib/power/ingest');
    startProductionRefresh();
  }
}
