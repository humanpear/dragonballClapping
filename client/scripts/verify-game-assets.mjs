import { readFile, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = resolve(clientRoot, "public");
const source = await readFile(resolve(clientRoot, "src/game/assetPaths.ts"), "utf8");
const paths = new Set([...source.matchAll(/"((?:\/images|\/audio|\/videos)\/[^\"]+)"/g)].map((match) => match[1]));
let total = 0;
let failures = 0;
for (const asset of paths) {
  const path = resolve(publicRoot, `.${asset}`);
  try {
    if (!path.startsWith(`${publicRoot}${sep}`)) throw new Error("path escapes public directory");
    const file = await stat(path);
    if (!file.isFile() || file.size === 0) throw new Error("empty or non-file asset");
    total += file.size;
  } catch (error) {
    failures += 1;
    console.error(`${asset}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(`${paths.size} referenced assets, ${(total / 1024 / 1024).toFixed(2)} MiB, ${failures} missing`);
process.exitCode = failures ? 1 : 0;
