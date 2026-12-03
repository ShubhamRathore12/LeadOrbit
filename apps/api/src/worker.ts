// Dedicated delivery worker: `npm run worker`. Scale horizontally by running more of these against the
// same RABBITMQ_URL and database; set RUN_WORKER=false on the API nodes so only workers send.
import 'dotenv/config';
import './lib/env.js';
import { startQueue } from './lib/queue.js';
import { assertSecureConfig } from './lib/security.js';

assertSecureConfig();
import { startWorkers, sweepOutbox } from './services/delivery.js';

if (!process.env.RABBITMQ_URL) {
  console.error('[worker] RABBITMQ_URL is required for a standalone worker (the in-process queue only works inside the API).');
  process.exit(1);
}
const q = await startQueue();
startWorkers();
const sweep = () => sweepOutbox().catch((e) => console.error('[worker] sweep failed', e));
setInterval(sweep, 30_000);
console.log('[worker] consuming leadorbit.email and leadorbit.whatsapp');
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { void q.close().finally(() => process.exit(0)); });
