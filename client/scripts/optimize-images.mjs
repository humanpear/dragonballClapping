import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = resolve(clientRoot, "public");
const source = await readFile(resolve(clientRoot, "src/game/assetPaths.ts"), "utf8");
const imageNames = [...new Set([...source.matchAll(/"\/images\/([^\"]+)\.(?:png|webp)"/g)].map((match) => match[1]))];
const report = [];

// Never overwrite the art masters. Only the four backgrounds are resized;
// every transparent pose/button is encoded losslessly at its original size.
for (const name of imageNames) {
  const input = resolve(publicRoot, "images", `${name}.png`);
  const output = resolve(publicRoot, "images", `${name}.webp`);
  const metadata = await sharp(input).metadata();
  const background = /(?:start-lobby-bg|background)-(?:desktop|mobile)$/.test(name);
  let pipeline = sharp(input);
  if (background) {
    pipeline = pipeline.resize({ width: name.endsWith("mobile") ? 960 : 1920, withoutEnlargement: true });
  }
  const info = await pipeline.webp(background
    ? { quality: 92, alphaQuality: 100, effort: 5 }
    : { lossless: true, effort: 5 }).toFile(output);
  report.push({
    source: `/images/${name}.png`,
    output: `/images/${name}.webp`,
    originalBytes: (await stat(input)).size,
    bytes: info.size,
    originalWidth: metadata.width,
    originalHeight: metadata.height,
    width: info.width,
    height: info.height,
    lossless: !background
  });
}
await writeFile(resolve(publicRoot, "images/optimized-manifest.json"), JSON.stringify(report, null, 2) + "\n");
const before = report.reduce((sum, item) => sum + item.originalBytes, 0);
const after = report.reduce((sum, item) => sum + item.bytes, 0);
console.log(`${report.length} images: ${(before / 1024 / 1024).toFixed(2)} → ${(after / 1024 / 1024).toFixed(2)} MiB (${(100 * (1 - after / before)).toFixed(1)}% smaller)`);
for (const entry of report.filter((item) => !item.lossless)) {
  console.log(`${entry.output}: ${entry.width}×${entry.height}, ${(entry.bytes / 1024).toFixed(0)} KiB`);
}
