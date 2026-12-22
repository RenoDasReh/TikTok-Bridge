// Bundles the bridge into one file and writes the licenses of everything bundled
// next to it. Usage: node scripts/build.mjs [outdir]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const bridge = resolve(import.meta.dirname, "..");

/**
 * Writes bridge.mjs, LICENSE and THIRD_PARTY_LICENSES.txt into outdir.
 * Returns the package.json of the bridge, for callers that need its version.
 */
export async function buildBridge(outdir = join(bridge, "dist")) {
  mkdirSync(outdir, { recursive: true });
  const result = await build({
    entryPoints: [join(bridge, "src/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "warning",
    metafile: true,
    // Optional native speed-ups of ws; it works without them.
    external: ["bufferutil", "utf-8-validate"],
    // Bundled CommonJS packages call require() for Node's own modules.
    banner: {
      js: "import { createRequire as __bridgeRequire } from 'node:module'; const require = __bridgeRequire(import.meta.url);",
    },
    outfile: join(outdir, "bridge.mjs"),
  });
  copyFileSync(join(bridge, "LICENSE"), join(outdir, "LICENSE"));
  writeFileSync(join(outdir, "THIRD_PARTY_LICENSES.txt"), thirdPartyLicenses(result.metafile));
  return JSON.parse(readFileSync(join(bridge, "package.json"), "utf8"));
}

/** License texts of every npm package that ended up in the bundle. */
function thirdPartyLicenses(metafile) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const match = /^(.*node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)/.exec(input);
    if (!match) continue;
    const folder = resolve(process.cwd(), match[1]);
    if (packages.has(folder)) continue;
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    packages.set(folder, manifest);
  }
  const sections = [...packages.entries()]
    .sort(([, a], [, b]) => a.name.localeCompare(b.name))
    .map(([folder, { name, version, license }]) => {
      const file = readdirSync(folder).find((entry) => /^(licen[cs]e|copying)(\.|$)/i.test(entry));
      const text = file ? readFileSync(join(folder, file), "utf8").trim() : `License: ${license ?? "unknown"}`;
      return `${name}@${version} (${license ?? "unknown"})\n${"=".repeat(72)}\n${text}\n`;
    });
  return `Third-party software bundled in bridge.mjs\n\n${sections.join("\n\n")}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const outdir = process.argv[2] ? resolve(process.argv[2]) : undefined;
  if (outdir && !existsSync(dirname(outdir))) throw new Error(`Folder missing: ${dirname(outdir)}`);
  await buildBridge(outdir);
}
