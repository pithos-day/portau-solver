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

/**
 * 画面認識のテスト用に、画面（劣化しない PNG）と読み取った内容を test/fixtures/<name>.png / .json に保存する。
 * 保存したファイル名（拡張子なし）を返す。
 */
export async function saveFixture(canvas: HTMLCanvasElement, labels: unknown): Promise<string> {
  const name = `capture-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("画面を画像にできませんでした");
  const post = async (ext: string, body: BodyInit) => {
    const res = await fetch(`/__fixture?name=${name}&ext=${ext}`, { method: "POST", body });
    if (!res.ok) throw new Error(`保存できませんでした（${res.status}）`);
  };
  await post("png", blob);
  await post("json", `${JSON.stringify(labels, null, 2)}\n`);
  return name;
}
