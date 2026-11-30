import html from "../dist/index.html";
import { courseApi } from "./api.ts";
import type { CourseDatabase } from "./database.ts";

export default {
  async fetch(
    request: Request,
    env: { DB: CourseDatabase },
  ): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) {
      try {
        return await courseApi(request, env.DB);
      } catch {
        return Response.json(
          {
            error:
              "Course storage is temporarily unavailable. Please try again.",
          },
          {
            status: 503,
            headers: { "Cache-Control": "private, no-store" },
          },
        );
      }
    }
    if (
      (path === "/" || path === "/index.html" || path.startsWith("/join/")) &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      return new Response(request.method === "HEAD" ? null : html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    return new Response("Not found", { status: 404 });
  },
};
