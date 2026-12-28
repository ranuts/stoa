import * as fs from "fs/promises";
import process from "process";

/** Removes a test folder with everything in it; the runtime has no recursive delete. */
export async function removeTestDir(dir: string): Promise<void> {
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const path = `${dir}/${name}`;
    if ((await fs.stat(path)).isDirectory()) await removeTestDir(path);
    else await fs.unlink(path);
  }
  await fs.rmdir(dir).catch(() => undefined);
}

/** The app's own folder does not exist under test, so a test that needs one names it. */
export function setDataDir(dir: string | null): void {
  Object.defineProperty(process, "dataDir", { value: dir, configurable: true });
}
