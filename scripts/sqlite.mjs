// Local SQLite adapter for the three D1 statement methods used by the course API.
export function binding(db) {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...values) {
          return {
            first: async () => statement.get(...values) ?? null,
            all: async () => ({ results: statement.all(...values) }),
            run: async () => ({
              meta: { changes: statement.run(...values).changes },
            }),
          };
        },
      };
    },
  };
}
