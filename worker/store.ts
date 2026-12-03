import type { Course, CourseDetails } from "../shared/course.ts";
import type { CourseDatabase } from "./database.ts";
import { ParticipantCipher } from "./crypto.ts";

export class CourseSizeError extends Error {
  constructor() {
    super(
      "Encrypted course data exceeds the storage limit. Reduce the roster or feedback size.",
    );
  }
}
export class CourseStore {
  constructor(
    readonly db: CourseDatabase,
    readonly cipher: ParticipantCipher,
  ) {}
  async readDetails(owner: string, id: string) {
    const row = await this.db
      .prepare(
        "SELECT revision,json_remove(payload,'$.people','$.enrolmentKeys','$.encryption','$.report') AS details FROM courses WHERE owner_id=? AND course_id=?",
      )
      .bind(owner, id)
      .first<{ revision: number; details: string }>();
    return row && {
      revision: row.revision,
      course: JSON.parse(row.details) as CourseDetails,
    };
  }
  async nextCourseCode(provider: string, year: string) {
    const prefix = `${provider}-${year}-`;
    const range = [prefix + "00001", prefix + "99999", prefix + "[0-9]".repeat(5)] as const;
    const usedCodes = "course_code_key BETWEEN ? AND ? AND course_code_key GLOB ?";
    const last = await this.db
      .prepare(`SELECT course_code_key AS code FROM courses WHERE ${usedCodes} ORDER BY course_code_key DESC LIMIT 1`)
      .bind(...range)
      .first<{ code: string }>();
    let serial = last ? Number(last.code.slice(-5)) + 1 : 1;
    if (serial > 99999) {
      // A manual code can use the last serial while earlier numbers are still free.
      const gap = await this.db
        .prepare(`WITH serials AS (
          SELECT CAST(substr(course_code_key, -5) AS INTEGER) AS used,
                 row_number() OVER (ORDER BY course_code_key) AS expected
          FROM courses WHERE ${usedCodes}
        ) SELECT min(expected) AS serial FROM serials WHERE used > expected`)
        .bind(...range)
        .first<{ serial: number | null }>();
      if (!gap?.serial) return undefined;
      serial = gap.serial;
    }
    return prefix + String(serial).padStart(5, "0");
  }
  async courseCodeInUse(code: string, owner: string, id: string) {
    return !!(await this.db
      .prepare("SELECT 1 FROM courses WHERE course_code_key = lower(?) AND (owner_id,course_id) <> (?,?)")
      .bind(code, owner, id)
      .first());
  }
  async read(owner: string, id: string) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await this.db
        .prepare(
          "SELECT revision,payload FROM courses WHERE owner_id=? AND course_id=?",
        )
        .bind(owner, id)
        .first<{ revision: number; payload: string }>();
      if (!row) return null;
      const course = await this.cipher.decrypt(row.payload, owner, id);
      if (JSON.parse(row.payload).encryption === 1)
        return { revision: row.revision, course };
      // Upgrade legacy data with a compare-and-swap so a simultaneous provider edit wins safely.
      const payload = await this.cipher.encrypt(course, owner, id);
      const result = await this.db
        .prepare(
          "UPDATE courses SET payload=? WHERE owner_id=? AND course_id=? AND revision=? AND payload=?",
        )
        .bind(payload, owner, id, row.revision, row.payload)
        .run();
      if (result.meta.changes) return { revision: row.revision, course };
    }
    throw Error("Course changed during encryption upgrade.");
  }
  async write(owner: string, id: string, revision: number, course: Course) {
    const payload = await this.cipher.encrypt(course, owner, id);
    if (new TextEncoder().encode(payload).length > 1900000)
      throw new CourseSizeError();
    const query =
      revision === 0
        ? this.db
            .prepare(
              "INSERT INTO courses (owner_id,course_id,title,revision,payload) VALUES (?,?,?,1,?) ON CONFLICT DO NOTHING",
            )
            .bind(owner, id, course.course, payload)
        : this.db
            .prepare(
              "UPDATE OR IGNORE courses SET title=?,payload=?,revision=revision+1 WHERE owner_id=? AND course_id=? AND revision=?",
            )
            .bind(course.course, payload, owner, id, revision);
    return (await query.run()).meta.changes === 1;
  }
  async migrateAll() {
    const { results } = await this.db
      .prepare(
        "SELECT owner_id,course_id FROM courses WHERE json_extract(payload,'$.encryption') IS NULL LIMIT 10",
      )
      .bind()
      .all<{ owner_id: string; course_id: string }>();
    for (const row of results) await this.read(row.owner_id, row.course_id);
    return results.length;
  }
}
