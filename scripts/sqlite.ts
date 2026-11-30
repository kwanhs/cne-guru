import type { DatabaseSync } from "node:sqlite";
import type { CourseDatabase } from "../worker/database.ts";

export function binding(db: DatabaseSync): CourseDatabase {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...values) {
          return {
            first: async <Row>() =>
              (statement.get(...values) as Row | undefined) ?? null,
            all: async <Row>() => ({
              results: statement.all(...values) as Row[],
            }),
            run: async () => ({
              meta: { changes: Number(statement.run(...values).changes) },
            }),
          };
        },
      };
    },
  };
}
