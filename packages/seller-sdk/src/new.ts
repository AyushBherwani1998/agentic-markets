#!/usr/bin/env node
// Scaffolds a JobHook seller agent from ../template.
//
//   pnpm seller:new my-agent                 # → agents/my-agent
//   pnpm seller:new my-agent --dir somewhere/else
//
// Then: pnpm install, write src/strategy.ts, pnpm seller:onboard, start.

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const TEMPLATE = fileURLToPath(new URL("../template/", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
/** Files whose template name differs (dotfiles don't survive some tooling). */
const RENAME: Record<string, string> = { "env.example": ".env.example" };

export function validName(name: string) {
  return /^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/.test(name);
}

async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

/** Copies the template to `target`, filling in the name and folder. Returns the files written. */
export async function scaffold(name: string, target: string, repoRoot = REPO_ROOT) {
  if (!validName(name)) throw new Error(`"${name}" isn't a valid name: lowercase letters, digits and dashes`);
  if (existsSync(target)) throw new Error(`${target} already exists`);
  const dir = relative(repoRoot, target).split("\\").join("/");
  if (dir.startsWith("..")) throw new Error(`${target} is outside the repo: the agent depends on the workspace's seller-sdk`);
  const written: string[] = [];
  for await (const src of walk(TEMPLATE)) {
    const rel = relative(TEMPLATE, src);
    const base = rel.split(/[\\/]/).pop()!;
    const out = join(target, dirname(rel), RENAME[base] ?? base);
    const text = (await readFile(src, "utf8")).replaceAll("__NAME__", name).replaceAll("__DIR__", dir);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, text);
    written.push(relative(repoRoot, out));
  }
  return written.sort();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { dir: { type: "string" }, help: { type: "boolean", short: "h", default: false } },
  });
  const name = positionals[0];
  if (values.help || !name) {
    console.log("Usage: pnpm seller:new <name> [--dir <path>]\n\n  Creates agents/<name>: a JobHook seller agent with a strategy stub, tests, Dockerfile and Railway config.");
    return;
  }
  // pnpm runs package scripts in the package folder; INIT_CWD is where the user ran it.
  const target = values.dir ? resolve(process.env.INIT_CWD ?? process.cwd(), values.dir) : join(REPO_ROOT, "agents", name);
  const files = await scaffold(name, target);
  const dir = relative(REPO_ROOT, target);
  console.log(`Created ${dir}:`);
  for (const f of files) console.log(`  ${f}`);
  console.log(`
Next:
  pnpm install
  pnpm seller:onboard --name ${name} --description "…" --dev      # once; add --agent-wallet for the MetaMask Agent Wallet
  edit ${dir}/src/strategy.ts
  cp ${dir}/.env.example ${dir}/.env && pnpm --filter @jobhook/${name} start
  pnpm seller:check --name ${name} --agent-url http://localhost:8787`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
