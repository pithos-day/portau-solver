import { cardLabel } from "../game/cards";
import { type Card, JOKER } from "../game/types";
import defaultTemplates from "../vision/defaultTemplates.json";
import type { Frame } from "../vision/detect";
import { templateFromPatch } from "../vision/glyph";
import {
  type CardReading,
  classify,
  type GlyphTemplate,
  type Observation,
  recognize,
} from "../vision/recognize";
import { type SeenState, syncSeen } from "../vision/sync";
import type { AppState } from "./appState";
import { logEvent, logFrame, saveFixture } from "./logger";

// 文字の切り出し方を変えたら番号を上げる（前の切り出し方で覚えた見本は合わなくなる）
const TEMPLATE_KEY = "portau-solver:templates:v3";
const AUTO_KEY = "portau-solver:vision-auto";
/** 同じ読み取り結果がこの回数続いたら反映する（アニメーション中の途中経過を拾わないため）。 */
const STABLE_FRAMES = 3;
const INTERVAL_MS = 400;
const LEARN_CARDS: Card[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, JOKER];

/** ログ用に、読み取ったカードと見本との距離をまとめる。 */
function summarize(obs: Observation) {
  const one = (r: CardReading) => ({
    card: r.card,
    distance: Math.round(r.distance * 1000) / 1000,
    rect: r.rect,
  });
  return {
    board: obs.board.map((r) => (r ? one(r) : null)),
    hands: [obs.hands[0].map(one), obs.hands[1].map(one)],
    turn: obs.turn,
  };
}

/** 画面の読み取りは手元で動かしているときだけ使える。 */
function visionAvailable(): boolean {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(location.hostname);
}

function loadLearned(): GlyphTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATE_KEY);
    return raw ? (JSON.parse(raw) as GlyphTemplate[]) : [];
  } catch {
    return [];
  }
}

function saveLearned(templates: GlyphTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATE_KEY, JSON.stringify(templates));
  } catch {
    // 保存できなくてもこのページを開いている間は使える
  }
}

function loadAuto(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "0";
  } catch {
    return true;
  }
}

interface Unknown {
  reading: CardReading;
  where: string;
  image: string;
}

export interface VisionHost {
  getApp: () => AppState;
  apply: (next: AppState, message: string) => void;
}

/** 画面共有で Warframe を読み取り、盤面を自動で更新する。 */
export class VisionController {
  private learned = loadLearned();
  private auto = loadAuto();
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas = document.createElement("canvas");
  private timer: number | undefined;
  private frame: ImageData | null = null;
  private obs: Observation | null = null;
  private unknowns: Unknown[] = [];
  private pendingKey = "";
  private stableCount = 0;
  private appliedKey = "";
  private status = "";
  private unknownLogKey = "";
  private unknownLoggedAt = 0;
  /** 読み込んだ画面の通し番号。同じ画面を何度もログに残さないために使う。 */
  private frameId = 0;
  private unknownLoggedFrame = -1;
  private root: HTMLElement | null = null;
  private readonly host: VisionHost;

  constructor(host: VisionHost) {
    this.host = host;
  }

  private get templates(): GlyphTemplate[] {
    return [...(defaultTemplates as GlyphTemplate[]), ...this.learned];
  }

  get capturing(): boolean {
    return this.stream !== null;
  }

  // ---- 表示 ----

  html(): string {
    if (!visionAvailable()) return "";
    return `
      <section class="vision">
        <div class="vision-main">
        <h2>画面から読み取る</h2>
        <p class="hint">Warframe の画面を共有すると、盤面と手札を読み取って自動で反映します（ゲームには何も入力しません）。</p>
        <div class="vision-buttons">
          ${
            this.capturing
              ? '<button type="button" class="ghost" data-action="vision-stop">共有をやめる</button>'
              : '<button type="button" class="ghost" data-action="vision-start">画面を共有</button>'
          }
          <label class="ghost file-button">画像から<input type="file" accept="image/*" data-action="vision-file" hidden /></label>
        </div>
        <label class="check"><input type="checkbox" data-action="vision-auto" ${this.auto ? "checked" : ""} /> 読み取った内容を自動で反映</label>
        <div class="vision-dyn">${this.dynamicHtml()}</div>
        </div>
        <canvas class="vision-preview" width="384" height="216" ${this.frame ? "" : "hidden"}></canvas>
      </section>`;
  }

  private dynamicHtml(): string {
    const parts: string[] = [];
    if (this.status) parts.push(`<p class="small vision-status">${this.status}</p>`);
    if (this.obs && this.unknowns.length === 0) {
      const buttons = [
        '<button type="button" class="ghost small" data-action="vision-fixture" title="画面と読み取った内容を test/fixtures/ に保存します。画面認識のテストに使われます">この画面を fixture に保存</button>',
      ];
      if (!this.auto)
        buttons.unshift(
          '<button type="button" class="ghost small" data-action="vision-apply">いまの画面を反映</button>',
        );
      parts.push(`<div class="vision-buttons">${buttons.join("")}</div>`);
    }
    if (this.unknowns.length > 0) {
      const items = this.unknowns
        .map(
          (u, i) => `
          <div class="learn">
            <img src="${u.image}" alt="読み取れなかったカード（${u.where}）" />
            <div>
              <div class="small muted">${u.where}</div>
              <div class="learn-buttons">${LEARN_CARDS.map(
                (c) =>
                  `<button type="button" class="pal small" data-action="vision-learn" data-index="${i}" data-card="${c}">${c === JOKER ? "Jo" : cardLabel(c)}</button>`,
              ).join("")}</div>
            </div>
          </div>`,
        )
        .join("");
      parts.push(
        `<p class="small">読み取れないカードがあります。どのカードか教えてください（次から自動で読めます）。</p>${items}`,
      );
    }
    if (this.learned.length > 0) {
      parts.push(
        `<p class="small muted">覚えた見本 ${this.learned.length} 個 <button type="button" class="ghost small" data-action="vision-forget">忘れる</button></p>`,
      );
    }
    return parts.join("");
  }

  /** 全体を描き直したあとに呼ぶ。プレビューを描き直す。 */
  afterRender(root: HTMLElement): void {
    this.root = root;
    this.drawPreview();
  }

  private refresh(): void {
    const dyn = this.root?.querySelector(".vision-dyn");
    if (dyn) dyn.innerHTML = this.dynamicHtml();
    const canvas = this.root?.querySelector<HTMLCanvasElement>(".vision-preview");
    if (canvas) canvas.hidden = !this.frame;
    this.drawPreview();
  }

  private drawPreview(): void {
    const canvas = this.root?.querySelector<HTMLCanvasElement>(".vision-preview");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !this.frame) return;
    const sx = canvas.width / this.frame.width;
    const sy = canvas.height / this.frame.height;
    ctx.drawImage(this.canvas, 0, 0, canvas.width, canvas.height);
    if (!this.obs) return;
    const readings = [
      ...this.obs.board.filter((r): r is CardReading => r !== null),
      ...this.obs.hands[0],
      ...this.obs.hands[1],
    ];
    ctx.lineWidth = 1.5;
    ctx.font = "bold 10px sans-serif";
    for (const r of readings) {
      ctx.strokeStyle = r.card === null ? "#ff5a5a" : "#4fe08a";
      ctx.strokeRect(r.rect.x * sx, r.rect.y * sy, r.rect.w * sx, r.rect.h * sy);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillText(
        r.card === null ? "?" : cardLabel(r.card),
        r.rect.x * sx + 2,
        r.rect.y * sy + 10,
      );
    }
  }

  // ---- 操作 ----

  /** data-action のついたボタンが押されたとき。扱ったら true。 */
  handleClick(el: HTMLElement): boolean {
    switch (el.dataset.action) {
      case "vision-start":
        void this.start();
        return true;
      case "vision-stop":
        this.stop();
        return true;
      case "vision-apply":
        this.applyNow();
        return true;
      case "vision-fixture":
        void this.saveFixture();
        return true;
      case "vision-learn":
        this.learn(Number(el.dataset.index), Number(el.dataset.card));
        return true;
      case "vision-forget":
        if (window.confirm("覚えたカードの見本を消しますか？")) {
          this.learned = [];
          saveLearned(this.learned);
          this.reprocess();
        }
        return true;
      default:
        return false;
    }
  }

  handleChange(el: HTMLInputElement): boolean {
    if (el.dataset.action === "vision-auto") {
      this.auto = el.checked;
      try {
        localStorage.setItem(AUTO_KEY, this.auto ? "1" : "0");
      } catch {
        // 保存できなくてもこのページでは効く
      }
      this.refresh();
      return true;
    }
    if (el.dataset.action === "vision-file") {
      const file = el.files?.[0];
      if (file) void this.loadFile(file);
      el.value = "";
      return true;
    }
    return false;
  }

  private async start(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 5 },
        audio: false,
      });
    } catch (e) {
      this.status = `画面を共有できませんでした（${e instanceof Error ? e.message : String(e)}）`;
      this.refreshAll();
      return;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = this.stream;
    await video.play();
    this.video = video;
    for (const track of this.stream.getVideoTracks())
      track.addEventListener("ended", () => this.stop());
    this.status = "読み取り中…";
    logEvent("vision-start", { width: video.videoWidth, height: video.videoHeight });
    this.pendingKey = "";
    this.stableCount = 0;
    this.timer = window.setInterval(() => this.tick(), INTERVAL_MS);
    this.refreshAll();
  }

  stop(): void {
    window.clearInterval(this.timer);
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.video = null;
    this.status = "共有を止めました";
    logEvent("vision-stop", {});
    this.refreshAll();
  }

  /** ボタンの表示を切り替えるため、パネル全体を描き直す。 */
  private refreshAll(): void {
    const section = this.root?.querySelector(".vision");
    if (!section) return;
    section.outerHTML = this.html();
    this.drawPreview();
  }

  private tick(): void {
    const video = this.video;
    if (!video || video.videoWidth === 0) return;
    this.canvas.width = video.videoWidth;
    this.canvas.height = video.videoHeight;
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    this.frameId++;
    this.process(ctx.getImageData(0, 0, this.canvas.width, this.canvas.height), false);
  }

  private async loadFile(file: File): Promise<void> {
    const bitmap = await createImageBitmap(file);
    this.canvas.width = bitmap.width;
    this.canvas.height = bitmap.height;
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(bitmap, 0, 0);
    this.frameId++;
    this.process(ctx.getImageData(0, 0, bitmap.width, bitmap.height), true);
  }

  private reprocess(): void {
    if (this.frame) this.process(this.frame, !this.capturing);
    else this.refresh();
  }

  /** 1 枚の画面を読み取り、安定していれば反映する。once は画像ファイルのとき（すぐ反映する）。 */
  private process(frame: ImageData, once: boolean): void {
    this.frame = frame;
    const obs = recognize(frame as Frame, this.templates);
    this.obs = obs;
    this.unknowns = this.collectUnknowns(obs);
    this.logUnknowns(obs);
    const seen = this.toSeen(obs);
    if (!seen) {
      this.status =
        obs.hands[0].length + obs.hands[1].length === 0
          ? "ポルタウの画面が見つかりません"
          : "読み取れないカードがあります";
      this.refresh();
      return;
    }
    const key = JSON.stringify(seen);
    if (key === this.pendingKey) this.stableCount++;
    else {
      this.pendingKey = key;
      this.stableCount = 1;
    }
    const stable = once || this.stableCount >= STABLE_FRAMES;
    if (stable && key !== this.appliedKey && this.auto) {
      this.applySeen(seen, key);
    } else {
      this.status = this.describe(seen, stable);
    }
    this.refresh();
  }

  private applyNow(): void {
    if (!this.obs) return;
    const seen = this.toSeen(this.obs);
    if (seen) this.applySeen(seen, JSON.stringify(seen));
    this.refresh();
  }

  /** 読み取れないカードが出たら、画面ごと保存する（同じ状態は 10 秒に 1 回まで）。 */
  private logUnknowns(obs: Observation): void {
    // 覚えさせるたびに同じ画面を読み直すので、1 つの画面は 1 回だけ残す
    if (this.unknowns.length === 0 || this.unknownLoggedFrame === this.frameId) return;
    const key = this.unknowns.map((u) => u.where).join(",");
    const now = Date.now();
    if (key === this.unknownLogKey && now - this.unknownLoggedAt < 10_000) return;
    this.unknownLogKey = key;
    this.unknownLoggedAt = now;
    this.unknownLoggedFrame = this.frameId;
    logEvent("vision-unknown", {
      frame: logFrame(this.canvas, "unknown"),
      unknowns: this.unknowns.map((u) => ({
        where: u.where,
        rect: u.reading.rect,
        glyph: u.reading.glyphBox,
        distance: u.reading.distance,
      })),
      readings: summarize(obs),
    });
  }

  /** いまの画面と読み取った内容を、画面認識のテスト用に保存する。 */
  private async saveFixture(): Promise<void> {
    const seen = this.obs ? this.toSeen(this.obs) : null;
    if (!seen) return;
    const board: Record<string, Card> = {};
    seen.board.forEach((c, slot) => {
      if (c !== null) board[String(slot)] = c;
    });
    // PNG にするのに数秒かかることがあるので、押したことが分かるようにしておく
    this.status = "fixture に保存中…";
    this.refresh();
    try {
      const name = await saveFixture(this.canvas, { board, hands: seen.hands, turn: seen.turn });
      this.status = `test/fixtures/${name}.png に保存しました`;
    } catch (e) {
      this.status = e instanceof Error ? e.message : String(e);
    }
    this.refresh();
  }

  private applySeen(seen: SeenState, key: string): void {
    this.appliedKey = key;
    const { app, events } = syncSeen(this.host.getApp(), seen);
    logEvent("vision-sync", {
      frame: logFrame(this.canvas, "sync"),
      seen,
      events,
      readings: this.obs ? summarize(this.obs) : null,
    });
    this.status = events.length > 0 ? `反映: ${events.join(" / ")}` : "変化なし";
    if (events.length > 0) this.host.apply(app, `画面から: ${events.join(" / ")}`);
  }

  private describe(seen: SeenState, stable: boolean): string {
    const n = seen.board.filter((c) => c !== null).length;
    const turn = seen.turn === null ? "手番不明" : seen.turn === 0 ? "自分の手番" : "相手の手番";
    return `盤面 ${n} 枚・手札 ${seen.hands[0].length} / ${seen.hands[1].length} 枚・${turn}${stable ? "" : "（安定待ち）"}`;
  }

  private toSeen(obs: Observation): SeenState | null {
    const readings = [
      ...obs.board.filter((r): r is CardReading => r !== null),
      ...obs.hands[0],
      ...obs.hands[1],
    ];
    if (readings.length === 0 || readings.some((r) => r.card === null)) return null;
    return {
      board: obs.board.map((r) => r?.card ?? null),
      hands: [obs.hands[0].map((r) => r.card as Card), obs.hands[1].map((r) => r.card as Card)],
      turn: obs.turn,
    };
  }

  private collectUnknowns(obs: Observation): Unknown[] {
    const out: Unknown[] = [];
    obs.board.forEach((r, slot) => {
      if (r && r.card === null) out.push(this.unknown(r, `盤面の ${slot + 1} 番目`));
    });
    obs.hands[1].forEach((r, i) => {
      if (r.card === null) out.push(this.unknown(r, `相手の手札の ${i + 1} 枚目`));
    });
    obs.hands[0].forEach((r, i) => {
      if (r.card === null) out.push(this.unknown(r, `自分の手札の ${i + 1} 枚目`));
    });
    return out;
  }

  private unknown(reading: CardReading, where: string): Unknown {
    // 隅の文字を中心に、カードの左上を切り出して見せる
    const r = reading.rect;
    const w = Math.max(8, Math.round(r.w * 0.45));
    const h = Math.max(8, Math.round(r.h * 0.45));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    // this.canvas にはいま読み取った画面がそのまま描かれている
    c.getContext("2d")?.drawImage(this.canvas, Math.round(r.x), Math.round(r.y), w, h, 0, 0, w, h);
    return { reading, where, image: c.toDataURL() };
  }

  private learn(index: number, card: Card): void {
    const u = this.unknowns[index];
    const template = u?.reading.patch ? templateFromPatch(card, u.reading.patch) : null;
    if (!u || !template) {
      this.status = "このカードは文字が見つからないので覚えられません";
      this.refresh();
      return;
    }
    this.learned.push(template);
    logEvent("vision-learn", { card, where: u.where, box: u.reading.glyphBox });
    saveLearned(this.learned);
    // 同じ形の別のカードもまとめて読めるようになることがある
    const check = classify(u.reading.patch, this.templates);
    this.status = check.card === card ? `${cardLabel(card)} を覚えました` : "覚えました";
    this.reprocess();
  }
}
