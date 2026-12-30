import { expect, test } from "nsh/test";
import { pushRequest, readPushAddress } from "./push";

test("only an address that something can be sent to is taken", () => {
  expect(readPushAddress("  https://api.day.app/key \n")).toBe("https://api.day.app/key");
  for (const bad of ["", "api.day.app/key", "ftp://x.dev/a", "javascript:alert(1)"]) expect(readPushAddress(bad)).toBe(null);
});

test("each service gets the words in the form it reads", () => {
  const bark = pushRequest("https://api.day.app/key", "做完了");
  expect(JSON.parse(String(bark.init.body))).toEqual({ title: "Stoa", body: "做完了" });
  const ntfy = pushRequest("https://ntfy.sh/topic", "做完了");
  expect([ntfy.url, ntfy.init.method, ntfy.init.body]).toEqual(["https://ntfy.sh/topic", "POST", "做完了"]);
  expect(pushRequest("https://x.dev/send?t={text}", "a b&c").url).toBe("https://x.dev/send?t=a%20b%26c");
});
