import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { openDatabase } from './db/connection.js';
import { migrate } from './db/migrate.js';
import { SyncRunStore } from './db/sync-run-store.js';
import { toIsoTimestamp } from './time.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;
// server/dist/server.js (or server/src/server.ts in dev) → web/dist.
const WEB_ROOT = fileURLToPath(new URL('../../web/dist', import.meta.url));

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const db = openDatabase(config.databasePath);
  const appliedMigrations = migrate(db);
  const interruptedSyncs = new SyncRunStore(db).failInterruptedRuns(toIsoTimestamp(new Date()));

  const app = buildApp({ config, db, webRoot: WEB_ROOT });
  app.log.info({ appliedMigrations, interruptedSyncs }, 'database ready');
  app.log.info(
    { webRoot: WEB_ROOT, served: existsSync(join(WEB_ROOT, 'index.html')) },
    'dashboard',
  );
  app.addHook('onClose', () => {
    db.close();
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => {
      app.log.error('shutdown timed out; exiting');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error({ err: error }, 'error during shutdown');
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ host: config.host, port: config.port });
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    // Message lists variable names and rules only, never values.
    console.error(error.message);
  } else {
    console.error('Failed to start server:', error);
  }
  process.exit(1);
});
