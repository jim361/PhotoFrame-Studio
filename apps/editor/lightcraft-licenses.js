import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** @param {string} output @returns {import('vite').Plugin} */
export function lightcraftLicenses(output) {
  return { name: 'lightcraft-license-bundle', closeBundle() {
    const source = new URL('../../packages/lightcraft-bridge/', import.meta.url);
    const destination = new URL(`${output}/`, import.meta.url);
    cpSync(fileURLToPath(new URL('licenses', source)), fileURLToPath(new URL('licenses', destination)), { recursive: true });
    cpSync(new URL('../../licenses/RUNTIME-NOTICES.txt', import.meta.url), new URL('licenses/RUNTIME-NOTICES.txt', destination));
    for (const name of ['NOTICE', 'dependency-sources.json', 'build-provenance.json']) {
      cpSync(fileURLToPath(new URL(name, source)), fileURLToPath(new URL(name, destination)));
    }
  } };
}
