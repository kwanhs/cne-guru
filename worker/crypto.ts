import type { Course } from "../shared/course.ts";
export const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes));
export const decode = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const utf8 = new TextEncoder();
export async function digest(value: string) {
  return encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(value))),
  );
}
export function randomToken() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
interface Sealed {
  v: 1;
  iv: string;
  data: string;
}
interface StoredCourse extends Omit<Course, "people"> {
  people: { id: string; fields: Record<string, Sealed> }[];
  enrolmentKeys?: string[];
  encryption: 1;
}
export class ParticipantCipher {
  private key: Promise<CryptoKey>;
  constructor(secret: string) {
    const bytes = decode(secret);
    if (bytes.length !== 32)
      throw Error(
        "PARTICIPANT_ENCRYPTION_KEY must contain 32 random bytes in base64.",
      );
    this.key = crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  }
  async seal(value: unknown, context: string): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf8.encode(context) },
      await this.key,
      utf8.encode(JSON.stringify(value)),
    );
    return { v: 1, iv: encode(iv), data: encode(new Uint8Array(data)) };
  }
  async open(value: Sealed, context: string): Promise<unknown> {
    if (value.v !== 1) throw Error("Unsupported encrypted field version.");
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: decode(value.iv),
        additionalData: utf8.encode(context),
      },
      await this.key,
      decode(value.data),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }
  async encrypt(course: Course, owner: string, id: string): Promise<string> {
    const people = await Promise.all(
      course.people.map(async (person) => {
        const personId = crypto.randomUUID();
        const fields = Object.fromEntries(
          await Promise.all(
            Object.entries(person)
              .filter(([, v]) => v !== undefined)
              .map(async ([field, value]) => [
                field,
                await this.seal(
                  value,
                  JSON.stringify([owner, id, personId, field]),
                ),
              ]),
          ),
        );
        return { id: personId, fields };
      }),
    );
    return JSON.stringify({
      ...course,
      enrolmentKeys: await Promise.all(
        [
          ...new Set(
            course.people.flatMap((p) => (p.learnerId ? [p.learnerId] : [])),
          ),
        ].map(digest),
      ),
      encryption: 1,
      people,
    } satisfies StoredCourse);
  }
  async decrypt(payload: string, owner: string, id: string): Promise<Course> {
    const stored = JSON.parse(payload);
    if (stored.encryption === undefined) return stored as Course;
    if (stored.encryption !== 1)
      throw Error("Unsupported participant encryption version.");
    const people = await Promise.all(
      (stored as StoredCourse).people.map(async (person) =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(person.fields).map(async ([field, value]) => {
              if (value.v !== 1)
                throw Error("Unsupported encrypted field version.");
              const plain = await crypto.subtle.decrypt(
                {
                  name: "AES-GCM",
                  iv: decode(value.iv),
                  additionalData: utf8.encode(
                    JSON.stringify([owner, id, person.id, field]),
                  ),
                },
                await this.key,
                decode(value.data),
              );
              return [field, JSON.parse(new TextDecoder().decode(plain))];
            }),
          ),
        ),
      ),
    );
    const { encryption, enrolmentKeys, ...course } = stored;
    return { ...course, people } as Course;
  }
}
