import type { DatabaseSync } from 'node:sqlite';
import { administratorPasswordMaxLength, administratorUsernameMaxLength, hashPassword } from './password.js';

export async function initializeAdministrator(database: DatabaseSync, username: string, password: string): Promise<boolean> {
  if (!username || username.length > administratorUsernameMaxLength || username.trim() !== username) {
    throw new Error('ADMIN_USERNAME must have 1–128 characters with no leading or trailing spaces');
  }
  if (password.length < 12 || password.length > administratorPasswordMaxLength) {
    throw new Error('The administrator password must have 12–256 characters');
  }

  const passwordHash = await hashPassword(password);
  const result = database.prepare(`
    INSERT INTO administrator (id, username, password_hash)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(username, passwordHash);
  return result.changes !== 0;
}
