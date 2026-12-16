import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, expect, it, vi } from "vitest";

const ENTRY = "6f1c1a52-8a7e-4f43-9d3b-2f5b0c9d1e11";
const FOLDER = "8b3e3c74-0c9a-4165-9f5d-4b7d2e1f3a33";
const mocks = vi.hoisted(() => ({ values: vi.fn(), batch: vi.fn(), del: vi.fn(), owned: [{ id: "owned" }] as { id: string }[] }));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => mocks.owned }) }),
    }),
    insert: () => ({ values: mocks.values }),
    delete: () => ({ where: (cond: unknown) => (mocks.del(cond), "delete") }),
    batch: mocks.batch,
  },
}));

import { placeEntry } from "@/lib/journal";

const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite"
) as typeof import("node:sqlite");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.values.mockReturnValue({ onConflictDoNothing: () => "insert" });
});

it.each([{ positions: [0, 3, 4] }, { positions: [] }])(
  "appends after remaining positions $positions",
  async ({ positions }) => {
    await placeEntry("owner", {
      entryId: ENTRY,
      fromIds: [],
      toId: FOLDER,
    });
    const query = new PgDialect().sqlToQuery(
      mocks.values.mock.calls[0][0].position
    );
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        "create table playlist_entries (playlist_id text, position integer)"
      );
      const insert = db.prepare("insert into playlist_entries values (?, ?)");
      positions.forEach(position => insert.run(FOLDER, position));
      insert.run("other-folder", 100);
      const result = db
        .prepare(`select ${query.sql.replace(/\$\d+/g, "?")} as position`)
        .get(...(query.params as SQLInputValue[]));
      expect(result!.position).toBe(
        positions.length ? Math.max(...positions) + 1 : 0
      );
      expect(mocks.batch).toHaveBeenCalledWith(["insert"]);
    } finally {
      db.close();
    }
  }
);

const OTHER = "7a2d2b63-9b8f-4054-8e4c-3a6c1d0e2f22";
const THIRD = "9c4f4d85-1dab-4276-a06e-5c8e3f2a4b44";

it("moves out of several folders and into another in ONE batch (delete + insert)", async () => {
  await placeEntry("owner", { entryId: ENTRY, fromIds: [FOLDER, OTHER], toId: THIRD });
  expect(mocks.batch).toHaveBeenCalledTimes(1);
  expect(mocks.batch).toHaveBeenCalledWith(["delete", "insert"]);
  expect(mocks.del).toHaveBeenCalledTimes(1);
});

it("sends an entry back to the root with a single delete", async () => {
  await placeEntry("owner", { entryId: ENTRY, fromIds: [FOLDER, OTHER], toId: null });
  expect(mocks.batch).toHaveBeenCalledWith(["delete"]);
  expect(mocks.values).not.toHaveBeenCalled();
});

it("never deletes the folder it is being added to, and does nothing when nothing changes", async () => {
  await placeEntry("owner", { entryId: ENTRY, fromIds: [FOLDER], toId: FOLDER });
  expect(mocks.del).not.toHaveBeenCalled();
  expect(mocks.batch).toHaveBeenCalledWith(["insert"]);
  mocks.batch.mockClear();
  await placeEntry("owner", { entryId: ENTRY, fromIds: [], toId: null });
  expect(mocks.batch).not.toHaveBeenCalled();
});

it("rejects malformed ids and folders/entries the owner does not have, before writing", async () => {
  await expect(placeEntry("owner", { entryId: "tmp-e-123", fromIds: [], toId: FOLDER })).rejects.toThrow();
  await expect(placeEntry("owner", { entryId: ENTRY, fromIds: ["tmp-1"], toId: null })).rejects.toThrow();
  mocks.owned = [];
  try {
    await expect(placeEntry("owner", { entryId: ENTRY, fromIds: [FOLDER], toId: null })).rejects.toThrow("not found");
  } finally {
    mocks.owned = [{ id: "owned" }];
  }
  expect(mocks.batch).not.toHaveBeenCalled();
});
