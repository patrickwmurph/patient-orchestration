import { handle } from '@/server/api';
import { getDb, ValidationError } from '@/server/db';
import { historicalMeasurement, populateIllustrativeAssumptions, saveBenchmark, type HistoricalInput, type SaveInput } from '@/server/services/benchmarks';

/** KPI settings (D23). Operations Manager and IT only; the services enforce the capability. */
export async function POST(req: Request) {
  return handle(({ actor, body }) => {
    const { action, ...input } = body;
    if (action === 'save') return saveBenchmark(getDb(), input as unknown as SaveInput, actor);
    if (action === 'preview') return historicalMeasurement(getDb(), input as unknown as HistoricalInput, actor);
    if (action === 'illustrative') return populateIllustrativeAssumptions(getDb(), actor);
    throw new ValidationError('Unknown action');
  }, req);
}
