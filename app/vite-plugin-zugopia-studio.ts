import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const COLLECTIONS = ["quests", "dialogues", "npcs", "items", "interiors", "scenarios"] as const;
const LOCALES = ["en", "de", "gsw"] as const;
const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

type CollectionName = (typeof COLLECTIONS)[number];
type LocaleCode = (typeof LOCALES)[number];

function isCollection(v: string): v is CollectionName {
  return (COLLECTIONS as readonly string[]).includes(v);
}

function isLocale(v: string): v is LocaleCode {
  return (LOCALES as readonly string[]).includes(v);
}

function readJsonDir<T = unknown>(dirPath: string): T[] {
  if (!fs.existsSync(dirPath)) return [];
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const items: T[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(dirPath, file), "utf-8");
    items.push(JSON.parse(raw) as T);
  }
  return items;
}

function readLocaleFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf-8");
  return JSON.parse(raw) as Record<string, string>;
}

function readJsonFileOrDefault<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, "utf-8");
  return JSON.parse(raw) as T;
}

export function buildContentBundle(contentRoot: string) {
  const bundle: Record<string, unknown> = {
    version: 1,
    generatedAt: new Date().toISOString(),
  };
  for (const col of COLLECTIONS) {
    bundle[col] = readJsonDir(path.join(contentRoot, col));
  }
  const locales: Record<string, Record<string, string>> = {};
  for (const loc of LOCALES) {
    locales[loc] = readLocaleFile(path.join(contentRoot, "locales", `${loc}.json`));
  }
  bundle.locales = locales;
  bundle.uiTheme = readJsonFileOrDefault(path.join(contentRoot, "ui_theme.json"), {});
  bundle.feedback = readJsonFileOrDefault(path.join(contentRoot, "feedback.json"), []);
  return bundle;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload, null, 2));
}

/**
 * Vite plugin providing:
 * 1. Live `/content/bundle.json` in dev AND static copy into `dist/content/bundle.json` on build.
 * 2. Local dev REST API (`/__studio/api/...`) writing git-friendly formatted JSON directly to `../content/`.
 * 3. Clean `/studio` route rewrite to `/studio.html` in dev mode.
 */
export function zugopiaStudioPlugin(contentRoot: string): Plugin {
  let outDir = "dist";

  return {
    name: "zugopia-studio-content-api",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const urlObj = new URL(req.url || "/", "http://localhost");
        const pathname = urlObj.pathname;

        // Clean /studio URL rewrite in dev mode
        if (pathname === "/studio" || pathname === "/studio/") {
          req.url = "/studio.html" + urlObj.search;
          next();
          return;
        }

        // Unified live bundle endpoint for Game & Studio
        if ((pathname === "/content/bundle.json" || pathname === "/__studio/api/bundle") && req.method === "GET") {
          try {
            const bundle = buildContentBundle(contentRoot);
            sendJson(res, 200, bundle);
          } catch (err) {
            sendJson(res, 500, { error: String(err) });
          }
          return;
        }

        // Save or delete a content entity: PUT / DELETE /__studio/api/content/:collection/:id
        const contentMatch = pathname.match(/^\/__studio\/api\/content\/([^/]+)\/([^/]+)$/);
        if (contentMatch) {
          const [, col, id] = contentMatch;
          if (!isCollection(col)) {
            sendJson(res, 400, { error: `Unknown collection: ${col}` });
            return;
          }
          if (!SAFE_ID_RE.test(id)) {
            sendJson(res, 400, { error: `Invalid entity id "${id}". Use lowercase a-z, 0-9, _ or -.` });
            return;
          }
          const dir = path.join(contentRoot, col);
          const filePath = path.join(dir, `${id}.json`);

          if (req.method === "PUT") {
            try {
              const raw = await readBody(req);
              const parsed = JSON.parse(raw);
              if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                sendJson(res, 400, { error: "Payload must be a JSON object." });
                return;
              }
              if (parsed.id && parsed.id !== id) {
                sendJson(res, 400, { error: `Payload id "${parsed.id}" does not match URL id "${id}".` });
                return;
              }
              fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2) + "\n", "utf-8");
              sendJson(res, 200, { ok: true, file: path.relative(contentRoot, filePath), data: parsed });
            } catch (err) {
              sendJson(res, 400, { error: `Failed to save ${col}/${id}: ${String(err)}` });
            }
            return;
          }

          if (req.method === "DELETE") {
            try {
              if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
              }
              sendJson(res, 200, { ok: true, deleted: id });
            } catch (err) {
              sendJson(res, 500, { error: String(err) });
            }
            return;
          }
        }

        // Save locale string table: PUT /__studio/api/locales/:lang
        const localeMatch = pathname.match(/^\/__studio\/api\/locales\/([^/]+)$/);
        if (localeMatch && req.method === "PUT") {
          const [, lang] = localeMatch;
          if (!isLocale(lang)) {
            sendJson(res, 400, { error: `Unsupported locale: ${lang}` });
            return;
          }
          try {
            const raw = await readBody(req);
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              sendJson(res, 400, { error: "Locale table must be a key-value JSON object." });
              return;
            }
            const sorted: Record<string, string> = {};
            for (const key of Object.keys(parsed).sort()) {
              const val = parsed[key];
              if (typeof val === "string") {
                sorted[key] = val;
              }
            }
            const dir = path.join(contentRoot, "locales");
            fs.mkdirSync(dir, { recursive: true });
            const filePath = path.join(dir, `${lang}.json`);
            fs.writeFileSync(filePath, JSON.stringify(sorted, null, 2) + "\n", "utf-8");
            sendJson(res, 200, { ok: true, locale: lang, keys: Object.keys(sorted).length });
          } catch (err) {
            sendJson(res, 400, { error: `Failed to save locale ${lang}: ${String(err)}` });
          }
          return;
        }

        // Save UI Theme tokens: PUT /__studio/api/ui-theme
        if (pathname === "/__studio/api/ui-theme" && req.method === "PUT") {
          try {
            const raw = await readBody(req);
            const parsed = JSON.parse(raw);
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              sendJson(res, 400, { error: "UI theme must be a JSON object." });
              return;
            }
            fs.mkdirSync(contentRoot, { recursive: true });
            const filePath = path.join(contentRoot, "ui_theme.json");
            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2) + "\n", "utf-8");
            sendJson(res, 200, { ok: true, file: "ui_theme.json" });
          } catch (err) {
            sendJson(res, 400, { error: `Failed to save ui_theme.json: ${String(err)}` });
          }
          return;
        }

        // Save Feedback Queue: PUT /__studio/api/feedback
        if (pathname === "/__studio/api/feedback" && req.method === "PUT") {
          try {
            const raw = await readBody(req);
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
              sendJson(res, 400, { error: "Feedback queue must be a JSON array." });
              return;
            }
            fs.mkdirSync(contentRoot, { recursive: true });
            const filePath = path.join(contentRoot, "feedback.json");
            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2) + "\n", "utf-8");
            sendJson(res, 200, { ok: true, count: parsed.length });
          } catch (err) {
            sendJson(res, 400, { error: `Failed to save feedback.json: ${String(err)}` });
          }
          return;
        }

        next();
      });
    },
    writeBundle() {
      // Emit static bundle.json into dist/content/bundle.json for production builds
      // Feedback pins are private working notes: never publish them.
      const bundle = { ...buildContentBundle(contentRoot), feedback: [] };
      const destDir = path.join(outDir, "content");
      fs.mkdirSync(destDir, { recursive: true });
      fs.writeFileSync(path.join(destDir, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n", "utf-8");
    },
  };
}
