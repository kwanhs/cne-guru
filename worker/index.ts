import {
  enrol,
  myCourses,
  registrationDetails,
  enrolmentLink,
} from "./enrolment.ts";
import { organisation, organisationSettings } from "./organisations.ts";
import type { Organisation } from "../shared/organisation.ts";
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
  ORG_DB: CourseDatabase;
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
      const workspaceAuth = path.startsWith("/api/workspace-auth/");
      const learnerAuth = path.startsWith("/api/auth/");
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
        if (path.startsWith("/api/enrol/") && request.method === "GET")
          return await registrationDetails(store, path.slice("/api/enrol/".length), env.ORG_DB);
        const auth = new Auth(env.DB, cipher, env.ACCOUNT_LOOKUP_KEY);
        const staff = new Auth(
          env.WORKSPACE_DB,
          cipher,
          env.ACCOUNT_LOOKUP_KEY,
          { learnerDb: env.DB },
        );
        if (workspaceAuth)
          return await workspaceAccess(request, staff, env.ORG_DB);
        if (learnerAuth && path !== "/api/auth/profile")
          return await auth.handle(request);
        const learner =
          path === "/api/auth/profile" ||
          path === "/api/my-courses" ||
          path.startsWith("/api/enrol/") ||
          path.startsWith("/api/join/") ||
          path.startsWith("/api/my-questions/");
        const identity = await (learner ? auth : staff).identity(request);
        if (!identity)
          return Response.json(
            { error: "Sign in to open your course workspace." },
            { status: 401, headers: { "Cache-Control": "no-store" } },
          );
        if (path === "/api/auth/profile" && request.method !== "GET")
          return await createProfile(
            request,
            env.CREDENTIALS_DB,
            auth,
            identity.id,
          );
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
        if (path === "/api/my-courses" && request.method === "GET")
          return myCourses(request, store, identity);
        if (path.startsWith("/api/enrol/") && profile)
          return enrol(
            request,
            store,
            identity,
            profile,
            path.slice("/api/enrol/".length),
          );
        let owner = identity.id;
        let org: Organisation | undefined;
        if (!learner) {
          const account = await staff.db
            .prepare("SELECT role FROM accounts WHERE id=?")
            .bind(identity.id)
            .first<{ role: string }>();
          if (account?.role !== "workspace")
            return Response.json(
              {
                error:
                  "An organisation workspace administrator account is required.",
              },
              { status: 403 },
            );
          org = await organisation(env.ORG_DB, staff, identity);
          owner = org.id;
          if (path === "/api/organisation")
            return await organisationSettings(request, env.ORG_DB, org);
          if (path.startsWith("/api/enrolment-links/"))
            return enrolmentLink(
              request,
              store,
              owner,
              path.slice("/api/enrolment-links/".length),
            );
        }
        const headers = new Headers(request.headers);
        headers.set("oai-authenticated-user-id", owner);
        headers.set("oai-authenticated-user-email", identity.email);
        headers.set("cne-email-verified", String(identity.verified));
        return await courseApi(new Request(request, { headers }), store, {
          ...env,
          profile: profile ?? undefined,
          organisation: org,
        });
      } catch (error) {
        if (error instanceof CourseSizeError)
          return Response.json(
            { error: error.message },
            { status: 413, headers: { "Cache-Control": "no-store" } },
          );
        return Response.json(
          {
            error: workspaceAuth
              ? "Workspace sign-in is temporarily unavailable. Please try again."
              : learnerAuth
                ? "Account service is temporarily unavailable. Please try again."
                : "Course storage is temporarily unavailable. Please try again.",
          },
          { status: 503, headers: { "Cache-Control": "private, no-store" } },
        );
      }
    }
    if (
      (path === "/workspace/settings" ||
        path.startsWith("/enrol/") ||
        path === "/workspace/accounts" ||
        path === "/workspace/login" ||
        path === "/login" ||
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
