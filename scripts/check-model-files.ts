#!/usr/bin/env bun
/**
 * Asks Hugging Face for the headers of every file the model catalog downloads: models, vision
 * files and draft models (`bun run check:models`). It needs the network and depends on what others
 * publish, so it is not part of `verify:all`. Run it after changing the catalog and before a release.
 */

import { MODELS, type ModelSpec } from "../packages/inference/src/models.ts";

const SITE = "https://huggingface.co";

interface CatalogFile {
  model: ModelSpec;
  kind: "model" | "vision" | "draft";
  repo: string;
  file: string;
}

/** llama.cpp gets a draft model as `repo:quant` and looks for the file itself, so this does too. */
async function draftFile(ref: string): Promise<{ repo: string; file: string }> {
  const [repo = "", quant = ""] = ref.split(":");
  const res = await fetch(`${SITE}/api/models/${repo}/tree/main`);
  const tree = res.ok ? ((await res.json()) as Array<{ path: string }>) : [];
  const found = tree.find(({ path }) => path.endsWith(`-${quant}.gguf`) && !path.includes("mmproj"));
  return { repo, file: found?.path ?? `*-${quant}.gguf` };
}

const files: CatalogFile[] = [];
for (const model of MODELS) {
  // Fermion downloads its own models, by name
  if (model.preferredBackend === "fermion") continue;
  files.push({ model, kind: "model", repo: model.hfRepo, file: model.hfFileHint });
  if (model.mmproj) files.push({ model, kind: "vision", repo: model.hfRepo, file: model.mmproj.file });
  if (model.draftHfRepo) files.push({ model, kind: "draft", ...(await draftFile(model.draftHfRepo)) });
}

let failures = 0;
const fail = (text: string) => {
  failures++;
  console.error(`✗ ${text}`);
};

const downloadBytes = new Map<string, number>();
for (const { model, kind, repo, file } of files) {
  const label = `${model.id} ${kind}: ${repo}/${file}`;
  const res = await fetch(`${SITE}/${repo}/resolve/main/${file}`, { method: "HEAD" }).catch(() => null);
  const bytes = Number(res?.headers.get("content-length") ?? 0);
  if (!res?.ok || bytes === 0) {
    fail(`${label} (${res ? `HTTP ${res.status}` : "no answer"})`);
    continue;
  }
  console.log(`✓ ${label} (${(bytes / 1e9).toFixed(1)} GB)`);
  if (kind !== "draft") downloadBytes.set(model.id, (downloadBytes.get(model.id) ?? 0) + bytes);
  if (kind === "vision" && model.mmproj?.sizeGb !== Number((bytes / 1e9).toFixed(1))) {
    fail(`${model.id}: the catalog says ${model.mmproj?.sizeGb} GB for the vision file`);
  }
}

for (const model of MODELS) {
  const bytes = downloadBytes.get(model.id);
  if (bytes && `${(bytes / 1e9).toFixed(1)} GB` !== model.sizeLabel) {
    fail(`${model.id}: the catalog says ${model.sizeLabel}, the download is ${(bytes / 1e9).toFixed(1)} GB`);
  }
}

console.log(failures === 0 ? `All ${files.length} files are there.` : `${failures} problem(s).`);
process.exit(failures === 0 ? 0 : 1);
