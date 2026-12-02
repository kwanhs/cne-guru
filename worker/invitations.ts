import type { CourseStore } from "./store.ts";
import { decode, encode } from "./crypto.ts";
interface Invitation {
  owner_id: string;
  course_id: string;
  email: string;
}
const context = "participant-invitation:v1";
export async function invitePath(store: CourseStore, invite: Invitation) {
  const sealed = await store.cipher.seal(invite, context);
  const code = encode(new TextEncoder().encode(JSON.stringify(sealed)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return "/join/" + code;
}
export async function readInvitation(store: CourseStore, token: string) {
  if (!/^[\w-]{70,1800}$/.test(token)) return null;
  try {
    const sealed = JSON.parse(
      new TextDecoder().decode(
        decode(token.replaceAll("-", "+").replaceAll("_", "/")),
      ),
    );
    return (await store.cipher.open(sealed, context)) as Invitation;
  } catch {
    return null;
  }
}
