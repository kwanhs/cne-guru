import { mkdir, readFile, writeFile, cp } from "node:fs/promises";
const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");
export async function build() {
  const [layout, style, report, workspace, api, manifest] = await Promise.all(
    [
      "app/layout.html",
      "app/style.css",
      "app/report.mjs",
      "app/workspace.mjs",
      "worker/api.mjs",
      ".openai/hosting.json",
    ].map(read),
  );
  const app =
    report.replace(/^export /gm, "") +
    "\n" +
    workspace.replace(/^import .*?;\n/, "");
  const html = layout
    .replace("/* STYLES */", () => style)
    .replace("/* APPLICATION */", () => app);
  const worker =
    api +
    "\nconst html = " +
    JSON.stringify(html) +
    `;\nexport default { async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/')) {try { return await courseApi(request, env.DB); } catch { return json({error:'Course storage is temporarily unavailable. Please try again.'},503); }}
    if ((path==='/' || path==='/index.html' || path.startsWith('/join/')) && (request.method==='GET' || request.method==='HEAD')) return new Response(request.method==='HEAD'?null:html, {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'}});
    return new Response('Not found',{status:404});
  }};\n`;
  await mkdir("dist/server", { recursive: true });
  await mkdir("dist/.openai", { recursive: true });
  await Promise.all([
    writeFile("dist/index.html", html),
    writeFile("dist/server/index.js", worker),
    writeFile("dist/.openai/hosting.json", manifest),
    cp("drizzle", "dist/drizzle", { recursive: true }),
  ]);
}
if (
  process.argv[1] &&
  import.meta.url ===
    (await import("node:url")).pathToFileURL(process.argv[1]).href
)
  await build();
