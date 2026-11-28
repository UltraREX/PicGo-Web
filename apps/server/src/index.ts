import { buildApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
const app = await buildApp({ config, logger: true });

async function stop() {
  await app.close();
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(error, 'Could not start PicGo-Web');
  await stop();
  process.exitCode = 1;
}
