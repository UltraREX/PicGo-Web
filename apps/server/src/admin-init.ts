import { text } from 'node:stream/consumers';
import { resolveDataDir } from './config.js';
import { openDatabase } from './database/index.js';
import { initializeAdministrator } from './services/administrator.js';

try {
  const username = process.env.ADMIN_USERNAME;
  if (!username) throw new Error('Set ADMIN_USERNAME before initializing the administrator account');

  let password = process.env.ADMIN_PASSWORD;
  if (!password && !process.stdin.isTTY) {
    password = (await text(process.stdin)).replace(/\r?\n$/, '');
  }
  if (!password) throw new Error('Pass the password via stdin or set ADMIN_PASSWORD');

  const database = openDatabase(resolveDataDir());
  try {
    if (!await initializeAdministrator(database, username, password)) {
      throw new Error('An administrator account already exists');
    }
    console.log('Administrator account initialized');
  } finally {
    database.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Administrator initialization failed');
  process.exitCode = 1;
}
