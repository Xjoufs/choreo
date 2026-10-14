import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCatalog } from './ground-truth-core.mjs';

export async function buildGroundTruthTool(catalogPath, outputPath) {
  const catalog = validateCatalog(JSON.parse(await readFile(catalogPath, 'utf8')));
  const base = dirname(fileURLToPath(import.meta.url));
  const template = await readFile(resolve(base, 'ground-truth.html'), 'utf8');
  const core = (await readFile(resolve(base, 'ground-truth-core.mjs'), 'utf8')).replace(/^export /gm, '');
  const serialized = JSON.stringify(catalog).replace(/</g, '\\u003c');
  const html = template.replace('/*__GROUND_TRUTH_CORE__*/', () => core)
    .replace('/*__GROUND_TRUTH_CATALOG__*/ null', () => serialized);
  if (html.includes('__GROUND_TRUTH_')) throw new Error('Unresolved template placeholder.');
  await mkdir(dirname(resolve(outputPath)), { recursive: true });
  await writeFile(outputPath, html, 'utf8');
  if (await readFile(outputPath, 'utf8') !== html) throw new Error('Output read-back mismatch.');
  return { output: resolve(outputPath), cases: catalog.cases.length, frameTimestamps: catalog.cases.reduce((n, item) => n + item.frameTimes.length, 0) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--catalog' || args[2] !== '--out') {
      throw new Error('Usage: node tools/research/build-ground-truth-tool.mjs --catalog CATALOG.json --out TOOL.html');
    }
    console.log(JSON.stringify(await buildGroundTruthTool(args[1], args[3])));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
