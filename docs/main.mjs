import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Node resolves symlinks in a module's URL but not in argv. Compare real paths,
// or a checker started through a symlink exits 0 without checking anything.
export const isMain = url => Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(url);
