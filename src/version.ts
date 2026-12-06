import { readFileSync } from 'node:fs';

/** Both src/ and published dist/ resolve the package manifest at this location. */
export const VERSION: string = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
