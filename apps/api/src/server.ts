import { buildApp } from './app';
import { startNotificationScheduler } from './modules/notifications/scheduler';
import { startErrorCountSender } from './modules/assistant/error-counts';
import { closePrintEngine } from './modules/pdf/pdf.service';

async function start() {
  const app = await buildApp();

  // Background daily-digest timer (no-op under test/reset envs). Registered
  // before listen(): Fastify forbids adding hooks once the instance is listening.
  const scheduler = startNotificationScheduler(app);
  const errorCounts = startErrorCountSender(app); // Help insights: finished days to the relay (docs/33)
  app.addHook('onClose', async () => {
    if (scheduler) clearInterval(scheduler);
    if (errorCounts) clearInterval(errorCounts);
    await closePrintEngine();
  });

  try {
    const port = Number(process.env['PORT']) || 3001;
    const address = await app.listen({ port, host: '0.0.0.0' });
    console.log(`ColdChain API server listening at ${address}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();
