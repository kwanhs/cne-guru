// The D1 operations the course API uses. Local preview implements the same contract with SQLite.
export interface CourseDatabase {
  prepare(sql: string): {
    bind(...values: (string | number | null)[]): {
      first<Row>(): Promise<Row | null>;
      all<Row>(): Promise<{ results: Row[] }>;
      run(): Promise<{ meta: { changes: number } }>;
    };
  };
}
