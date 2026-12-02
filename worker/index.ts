import { workspaceAccess } from "./workspace-access.ts";
import { getProfile, createProfile } from "./credentials.ts";
import classroom from "../dist/classroom.html";
import html from "../dist/index.html";
import { courseApi } from "./api.ts";
import type { CourseDatabase } from "./database.ts";
import { ParticipantCipher } from "./crypto.ts";
import { CourseStore, CourseSizeError } from "./store.ts";
import { Auth } from "./auth.ts";
import type { ClassroomConfig } from "./classroom.ts";
export interface Env extends ClassroomConfig {
  DB: CourseDatabase;
  WORKSPACE_DB: CourseDatabase;
  CREDENTIALS_DB: CourseDatabase;
  QUESTIONS_DB: CourseDatabase;
  PARTICIPANT_ENCRYPTION_KEY: string;
  ACCOUNT_LOOKUP_KEY: string;
  DATA_MIGRATION_TOKEN?: string;
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/classroom" && request.method === "GET")
      return new Response(classroom, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "frame-ancestors 'self'",
        },
      });
    if (path.startsWith("/api/")) {
      try {
        const cipher = new ParticipantCipher(env.PARTICIPANT_ENCRYPTION_KEY);
        const store = new CourseStore(env.DB, cipher);
        if (path === "/api/security/migrate") {
          if (
            !env.DATA_MIGRATION_TOKEN ||
            request.headers.get("Authorization") !==
              "Bearer " + env.DATA_MIGRATION_TOKEN ||
            request.method !== "POST"
          )
            return new Response("Forbidden", { status: 403 });
          return Response.json(
            { processed: await store.migrateAll() },
            { headers: { "Cache-Control": "no-store" } },
          );
        }
        const auth = new Auth(env.DB, cipher, env.ACCOUNT_LOOKUP_KEY);
        const staff = new Auth(
          env.WORKSPACE_DB,
          cipher,
          env.ACCOUNT_LOOKUP_KEY,
          { learnerDb: env.DB },
        );
        if (path.startsWith("/api/workspace-auth/"))
          return workspaceAccess(request, staff);
        if (path.startsWith("/api/auth/") && path !== "/api/auth/profile")
          return auth.handle(request);
        const learner =
          path === "/api/auth/profile" ||
          path.startsWith("/api/join/") ||
          path.startsWith("/api/my-questions/");
        const identity = await (learner ? auth : staff).identity(request);
        if (!identity)
          return Response.json(
            { error: "Sign in to open your course workspace." },
            { status: 401, headers: { "Cache-Control": "no-store" } },
          );
        if (path === "/api/auth/profile" && request.method !== "GET")
          return createProfile(request, env.CREDENTIALS_DB, auth, identity.id);
        const profile = learner
          ? await getProfile(env.CREDENTIALS_DB, auth, identity.id)
          : null;
        if (path === "/api/auth/profile")
          return Response.json(
            { complete: !!profile },
            { headers: { "Cache-Control": "no-store" } },
          );
        if (learner && !profile)
          return Response.json(
            { error: "Complete your professional profile first." },
            { status: 403 },
          );
        const headers = new Headers(request.headers);
        headers.set("oai-authenticated-user-id", identity.id);
        headers.set("oai-authenticated-user-email", identity.email);
        headers.set("cne-email-verified", String(identity.verified));
        return await courseApi(new Request(request, { headers }), store, {
          ...env,
          profile: profile ?? undefined,
        });
      } catch (error) {
        if (error instanceof CourseSizeError)
          return Response.json(
            { error: error.message },
            { status: 413, headers: { "Cache-Control": "no-store" } },
          );
        return Response.json(
          {
            error:
              "Course storage is temporarily unavailable. Please try again.",
          },
          { status: 503, headers: { "Cache-Control": "private, no-store" } },
        );
      }
    }
    if (
      (path === "/workspace/accounts" ||
        path === "/workspace/login" ||
        path === "/workspace" ||
        path === "/" ||
        path === "/index.html" ||
        path.startsWith("/join/")) &&
      ["GET", "HEAD"].includes(request.method)
    )
      return new Response(request.method === "HEAD" ? null : html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-cache",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin",
        },
      });
    return new Response("Not found", { status: 404 });
  },
};
