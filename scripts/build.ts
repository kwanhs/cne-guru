import { build as bundle } from "esbuild";
import { mkdir, readFile, writeFile, cp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export async function build() {
  const [layout, style, client] = await Promise.all([
    readFile("app/layout.html", "utf8"),
    readFile("app/style.css", "utf8"),
    bundle({
      entryPoints: ["app/workspace.ts"],
      bundle: true,
      format: "esm",
      target: "es2022",
      write: false,
    }),
  ]);
  const html = layout
    .replace("/* STYLES */", () => style)
    .replace("/* APPLICATION */", () => client.outputFiles[0].text);
  await mkdir("dist/.openai", { recursive: true });
  await writeFile("dist/index.html", html);
  const classroom = await bundle({
    entryPoints: ["app/classroom.ts"],
    bundle: true,
    format: "iife",
    write: false,
    target: "es2022",
  });
  await writeFile(
    "dist/classroom.html",
    (await readFile("app/classroom.html", "utf8")).replace(
      "/* CLASSROOM */",
      () => classroom.outputFiles[0].text,
    ),
  );
  await Promise.all([
    bundle({
      entryPoints: ["worker/index.ts"],
      outfile: "dist/server/index.js",
      bundle: true,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      loader: { ".html": "text" },
    }),
    cp(".openai/hosting.json", "dist/.openai/hosting.json"),
    cp("drizzle", "dist/drizzle", { recursive: true }),
  ]);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await build();
