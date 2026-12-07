import { expect, test } from "bun:test";

import { record, TRANSCRIPTS } from "./transcripts.js";

test("transcripts.txt is up to date with packages/link", async () => {
  const recorded = await record();
  const committed = await Bun.file(TRANSCRIPTS).text();
  expect(recorded === committed).toBe(true);
}, 60_000);
