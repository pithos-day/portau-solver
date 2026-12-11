import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

const LOG_DIR = "logs";
const FIXTURE_DIR = "test/fixtures";

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** ファイル名に使えない文字を除く。 */
function safe(name: string): string {
  return name.replace(/[^\w.-]/g, "_").slice(0, 120);
}

/**
 * 手元で動かしているときだけ、ブラウザから送られたログを logs/ に保存する。
 * - POST /__log?session=…        1 行の JSON を logs/<session>.jsonl に追記
 * - POST /__game?name=…           終わった試合の記録を logs/games/<name>.json に保存
 * - POST /__frame?session=…&name=… 画面のスクリーンショット（JPEG）を logs/<session>/<name>.jpg に保存
 * - POST /__fixture?name=…&ext=png|json 画面認識のテスト用の画像とラベルを test/fixtures/<name>.<ext> に保存
 */
function localLog(): Plugin {
  const handler = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.method !== "POST" || !req.url?.startsWith("/__")) return next();
    const url = new URL(req.url, "http://localhost");
    const session = safe(url.searchParams.get("session") ?? "session");
    try {
      const body = await readBody(req);
      mkdirSync(join(LOG_DIR, session), { recursive: true });
      if (url.pathname === "/__log") {
        appendFileSync(join(LOG_DIR, `${session}.jsonl`), `${body.toString("utf8").trim()}\n`);
      } else if (url.pathname === "/__game") {
        mkdirSync(join(LOG_DIR, "games"), { recursive: true });
        writeFileSync(
          join(LOG_DIR, "games", `${safe(url.searchParams.get("name") ?? "game")}.json`),
          body,
        );
      } else if (url.pathname === "/__fixture") {
        const ext = url.searchParams.get("ext") === "json" ? "json" : "png";
        writeFileSync(
          join(FIXTURE_DIR, `${safe(url.searchParams.get("name") ?? "fixture")}.${ext}`),
          body,
        );
      } else if (url.pathname === "/__frame") {
        writeFileSync(
          join(LOG_DIR, session, `${safe(url.searchParams.get("name") ?? "frame")}.jpg`),
          body,
        );
      } else {
        return next();
      }
      res.statusCode = 204;
      res.end();
    } catch (e) {
      res.statusCode = 500;
      res.end(String(e));
    }
  };
  return {
    name: "local-log",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [localLog()],
});
