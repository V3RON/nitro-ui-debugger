// The committed transcripts must be what today's TypeScript link does: the C++ test replays the file.
import { expect, test } from "bun:test";

import { record, TRANSCRIPTS } from "./transcripts.js";

test("transcripts.txt is up to date with packages/link", async () => {
  const recorded = await record();
  const committed = await Bun.file(TRANSCRIPTS).text();
  // compared as a boolean so that a mismatch does not print the whole file twice
  expect(recorded === committed).toBe(true);
}, 60_000);
