import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function buildCafeTab(outdir, config) {
  await mkdir(outdir, { recursive: true });
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['cafe-tab/app.js', 'cafe-tab/app.css'],
    outdir,
    entryNames: 'cafe-tab-[hash]',
    bundle: true,
    format: 'iife',
    target: 'es2022',
    metafile: true,
    minify: true,
    define: { CAFE_CONFIG: JSON.stringify(config) },
  });
  const files = Object.keys(result.metafile.outputs).map(file => basename(file));
  const assets = { js: files.find(file => file.endsWith('.js')), css: files.find(file => file.endsWith('.css')) };
  await writeFile(join(outdir, 'assets.json'), JSON.stringify(assets, null, 2) + '\n');
  await writeFile(join(outdir, 'index.html'), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Café tab</title>
  <link rel="stylesheet" href="./${assets.css}">
  <script defer src="./${assets.js}"></script>
</head>
<body><main></main></body>
</html>
`);
  await writeFile(join(outdir, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex
/${assets.js}
  Cache-Control: public, max-age=31536000, immutable
/${assets.css}
  Cache-Control: public, max-age=31536000, immutable
`);
  return assets;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const {
    CAFE_SPACE_ID: spaceId = '',
    CAFE_SPACE_ORIGIN: spaceOrigin = '',
    CAFE_ZERO_VAT_PRODUCT_IDS: zeroVatIds = '',
  } = process.env;
  if (!/^[\w-]+$/.test(spaceId) || !/^https:\/\/[a-z\d][a-z\d.-]+(?::\d+)?$/i.test(spaceOrigin)
    || new URL(spaceOrigin).origin !== spaceOrigin) {
    throw new Error('Set CAFE_SPACE_ID to the Cobot v2 space ID and CAFE_SPACE_ORIGIN to its exact HTTPS origin.');
  }
  const outdir = join(root, 'dist', 'cafe-tab');
  await rm(outdir, { recursive: true, force: true });
  const assets = await buildCafeTab(outdir, {
    spaceId, spaceOrigin, zeroVatProductIds: zeroVatIds.split(',').map(id => id.trim()).filter(Boolean),
  });
  console.log(`Café tab assets in dist/cafe-tab: ${assets.js}, ${assets.css}`);
}
