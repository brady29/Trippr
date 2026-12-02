import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySchema, createGraphClient } from "../src/db";
import { backupCounts, compareCounts, exportGraph, graphCounts, restoreGraph } from "../src/db/backup";
import { decodeBackup, encodeBackup } from "../src/db/backup-store";
import { startHarness, type Harness } from "./harness";

const ROOT = resolve(import.meta.dirname, "../../..");

describe("backup and restore", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => h?.close());

  it("exports page by page, the same as in one page, and leaves place vectors in the database", async () => {
    const vector = h.db.dialect === "falkordb" ? "vecf32([0.25, 0.5, 0.75])" : "[0.25, 0.5, 0.75]";
    await h.db.query(`CREATE (:BackupVecProbe {id: 'probe', name: 'kept', embedding: ${vector}})`);
    try {
      const whole = await exportGraph(h.db, undefined, 1_000_000);
      const paged = await exportGraph(h.db, undefined, 7);
      expect(paged.nodes.length).toBeGreaterThan(50);
      expect(paged.nodes).toEqual(whole.nodes);
      expect(paged.relationships).toEqual(whole.relationships);
      expect(new Set(paged.nodes.map((n) => n.id)).size).toBe(paged.nodes.length);

      const probe = paged.nodes.find((n) => n.labels.includes("BackupVecProbe"));
      expect(probe?.props).toEqual({ id: "probe", name: "kept" });
      expect(paged.nodes.some((n) => "embedding" in n.props)).toBe(false);
    } finally {
      await h.db.query("MATCH (n:BackupVecProbe) DELETE n");
    }
  });

  it("on Neo4j (one database): exports, wipes and rebuilds the same database identically", async () => {
    if (h.db.dialect !== "neo4j") return;
    const backup = decodeBackup(encodeBackup(await exportGraph(h.db)));
    const counts = backupCounts(backup);
    expect(counts.nodes).toBeGreaterThan(50);
    await h.db.dropAll();
    await applySchema(h.db, readFileSync(resolve(ROOT, "db/schema/neo4j.cypher"), "utf8"));
    await restoreGraph(h.db, backup, { batchSize: 50 });
    expect(compareCounts(counts, await graphCounts(h.db))).toEqual([]);
    const [left] = await h.db.query<{ n: number }>("MATCH (n:RestoreTmp) RETURN count(n) AS n");
    expect(left?.n).toBe(0);
    // The app still works on the restored database.
    const route = await h.db.query<{ id: string }>("MATCH (:Trip {id: 'asia-2027'})-[:HAS_ROUTE]->(r:Route) RETURN r.id AS id");
    expect(route.length).toBeGreaterThan(0);
  });

  it("exports the seeded trip and rebuilds an identical graph from it", async () => {
    if (h.db.dialect !== "falkordb") return; // Neo4j Community has one database: the test above covers it.
    const backup = decodeBackup(encodeBackup(await exportGraph(h.db)));
    const counts = backupCounts(backup);
    expect(counts.nodes).toBeGreaterThan(50);
    expect(counts.labels.Trip).toBeGreaterThanOrEqual(1);

    const scratch = await createGraphClient({ ...h.config, FALKORDB_GRAPH: `restore_${randomBytes(4).toString("hex")}` });
    try {
      await applySchema(scratch, readFileSync(resolve(ROOT, "db/schema/falkordb.cypher"), "utf8"));
      await restoreGraph(scratch, backup, { batchSize: 50 });
      expect(compareCounts(counts, await graphCounts(scratch))).toEqual([]);

      // Properties and edges come back as they were, and the scaffolding is gone.
      const [route] = await h.db.query<{ id: string; name: string; stops: number }>(
        "MATCH (r:Route)-[:HAS_STOP]->(s:Stop) RETURN r.id AS id, r.name AS name, count(s) AS stops ORDER BY id LIMIT 1",
      );
      const [copy] = await scratch.query<{ id: string; name: string; stops: number }>(
        "MATCH (r:Route {id: $id})-[:HAS_STOP]->(s:Stop) RETURN r.id AS id, r.name AS name, count(s) AS stops",
        { id: route!.id },
      );
      expect(copy).toEqual(route);
      const [left] = await scratch.query<{ n: number }>("MATCH (n:RestoreTmp) RETURN count(n) AS n");
      expect(left?.n).toBe(0);
      const [bids] = await scratch.query<{ n: number }>("MATCH (n) WHERE n.restoreBid IS NOT NULL RETURN count(n) AS n");
      expect(bids?.n).toBe(0);

      // A second restore into the same graph is refused.
      await expect(restoreGraph(scratch, backup)).rejects.toThrow(/already has/);
      // A restore killed part way leaves its index behind; the next one reuses it instead of failing.
      await scratch.dropAll();
      await applySchema(scratch, readFileSync(resolve(ROOT, "db/schema/falkordb.cypher"), "utf8"));
      await scratch.query("CREATE INDEX FOR (n:RestoreTmp) ON (n.restoreBid)");
      await restoreGraph(scratch, backup, { batchSize: 200 });
      expect(compareCounts(counts, await graphCounts(scratch))).toEqual([]);
    } finally {
      await scratch.dropAll();
      await scratch.close();
    }
  });
});
