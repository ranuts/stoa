import { expect, test } from "nsh/test";
import { loadRfbCredentialsSecure, saveRfbCredentialsSecure } from "./keychain";

const hexOf = (text: string) =>
  Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("");

/** Prints a value as macOS `security -w` does: as hex once it holds anything beyond ASCII. */
const asSecurityPrints = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : hexOf(value));

test("a screen sharing login with other letters is still there after a restart", async () => {
  let entry = "";
  const save = async (value: string) => {
    entry = value;
    return true;
  };
  const load = async () => asSecurityPrints(entry);
  const login = { username: "José 小明", password: "pässwörd\\\"密码 🙂" };
  await saveRfbCredentialsSecure(login.username, login.password, save);
  // Nothing in the entry makes `security` print hex
  expect(asSecurityPrints(entry)).toBe(entry);
  expect(await loadRfbCredentialsSecure(load)).toEqual(login);

  // An entry from an older version
  entry = JSON.stringify(login);
  expect(await loadRfbCredentialsSecure(load)).toEqual(login);
});
