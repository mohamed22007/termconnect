// Usage : licences.mjs <métafichier esbuild> <autres paquets…> : écrit les licences des bibliothèques livrées.
import { readdirSync, readFileSync } from 'node:fs';

const [meta, ...autres] = process.argv.slice(2);
const inclus = Object.keys(JSON.parse(readFileSync(meta, 'utf8')).inputs)
  .map((f) => /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1])
  .filter(Boolean);
for (const nom of [...new Set([...inclus, ...autres])].sort()) {
  const dossier = `node_modules/${nom}`;
  const p = JSON.parse(readFileSync(`${dossier}/package.json`, 'utf8'));
  const source = typeof p.repository === 'string' ? p.repository : p.repository?.url;
  console.log(`===== ${nom} ${p.version} (${p.license})\nCode source : ${source}\n`);
  const licence = readdirSync(dossier).find((f) => /^licen[cs]e/i.test(f));
  if (licence) console.log(readFileSync(`${dossier}/${licence}`, 'utf8'));
}
