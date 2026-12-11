/**
 * 手元の開発サーバー（vite.config.ts の local-log）にログを送る。
 * サーバーがなければ（公開したページなど）最初の失敗で送るのをやめる。
 */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]", "::1"];
const session = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
let enabled = LOCAL_HOSTS.includes(location.hostname);
let frameCount = 0;

export function logEvent(type: string, data: unknown): void {
  if (!enabled) return;
  const line = JSON.stringify({ t: new Date().toISOString(), type, data });
  fetch(`/__log?session=${session}`, { method: "POST", body: line }).then(
    (res) => {
      if (!res.ok) enabled = false;
    },
    () => {
      enabled = false;
    },
  );
}

/** 終わった試合の記録を logs/games/<id>.json に保存する。 */
export function logGame(record: { id: string }): void {
  if (!enabled) return;
  fetch(`/__game?session=${session}&name=${encodeURIComponent(record.id)}`, {
    method: "POST",
    body: JSON.stringify(record, null, 2),
  }).catch(() => {
    enabled = false;
  });
}

/** 画面のスクリーンショットを保存し、ログに書くファイル名を返す。 */
export function logFrame(canvas: HTMLCanvasElement, reason: string): string | null {
  if (!enabled || canvas.width === 0) return null;
  const name = `${String(++frameCount).padStart(4, "0")}-${reason}`;
  canvas.toBlob(
    (blob) => {
      if (!blob) return;
      fetch(`/__frame?session=${session}&name=${encodeURIComponent(name)}`, {
        method: "POST",
        body: blob,
      }).catch(() => {
        enabled = false;
      });
    },
    "image/jpeg",
    0.9,
  );
  return `${session}/${name}.jpg`;
}
