import { expect, test } from "nsh/test";
import { createGatewayRestarter } from "./gateway-restart";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `failures` starts fail before one works. */
function restarterWith(failures: number) {
  const starts: Array<string | undefined> = [];
  const givenUp: string[] = [];
  const restarter = createGatewayRestarter(
    {
      start: async (token) => {
        starts.push(token);
        if (starts.length <= failures) throw new Error("port in use");
        restarter.started();
      },
      onGiveUp: (reason) => givenUp.push(reason),
    },
    [1, 1, 1],
  );
  return { restarter, starts, givenUp };
}

test("a gateway that ended by itself starts again with the token of its clients", async () => {
  const { restarter, starts, givenUp } = restarterWith(1);
  restarter.started();
  restarter.ended("tok");
  await wait(60);
  expect([starts, givenUp]).toEqual([["tok", "tok"], []]);
});

test("a gateway that cannot be brought back is reported once", async () => {
  const { restarter, starts, givenUp } = restarterWith(99);
  restarter.started();
  restarter.ended("tok");
  await wait(100);
  expect([starts.length, givenUp]).toEqual([3, ["port in use"]]);
});

test("one that keeps ending right after its start is given up, one that ran for long is not", async () => {
  const { restarter, starts, givenUp } = restarterWith(0);
  for (let i = 0; i < 3; i++) {
    restarter.ended("tok");
    await wait(30);
  }
  restarter.ended("tok", Date.now() + 60 * 60_000);
  await wait(30);
  expect([starts.length, givenUp]).toEqual([4, []]);
  for (let i = 0; i < 3; i++) {
    restarter.ended("tok");
    await wait(30);
  }
  expect(givenUp.length).toBe(1);
});

test("what the user does replaces the planned start", async () => {
  const { restarter, starts } = restarterWith(0);
  restarter.ended("tok");
  // The token goes on with the start that the user asks for, also if the first one fails
  expect([restarter.cancel(), restarter.cancel()]).toEqual(["tok", "tok"]);
  restarter.started();
  expect(restarter.cancel()).toBe(undefined);
  await wait(30);
  expect(starts).toEqual([]);
});
