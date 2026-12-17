import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

/** What the camera reads about a member: their taste profile's JSON (User.tasteJson), if they have one. */
export function cameraRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  return {
    /** The stored taste JSON, or null (no user, no quiz taken yet, or a version without taste profiles). */
    async tasteJson(userId: string): Promise<string | null> {
      const [row] = await db.query<{ json: unknown }>(q("camera/taste"), { userId }, { readOnly: true });
      return typeof row?.json === "string" ? row.json : null;
    },
  };
}
