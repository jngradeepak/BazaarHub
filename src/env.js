import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Loads `.env.local` and `.env` from `rootDir` into `process.env` without
 * overwriting variables that are already set in the process environment.
 */
export function loadEnvFiles(rootDir = DEFAULT_ROOT_DIR) {
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.join(rootDir, filename);
    try {
      process.loadEnvFile(filePath);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    }
  }
}

loadEnvFiles();
