import "./style.css";
import { cardLabel, slotLabel } from "./game/cards";
import { deckTotal } from "./game/rules";
import { type Card, JOKER, type PlayerId, SLOT_COUNT } from "./game/types";
import type { SolveResult } from "./solver/solver";
import type { SolveRequest, SolveResponse } from "./solver/worker";
import {
  type AppState,
  applyToApp,
  boardCards,
  initialAppState,
  type SlotInput,
  toGameState,
} from "./ui/appState";
import { describeAction, formatSigned } from "./ui/format";

const STORAGE_KEY = "portau-solver:state";
const PLAYER_NAMES = ["自分", "相手"] as const;
const PALETTE: Card[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, JOKER];

function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const init = initialAppState();
      const parsed = JSON.parse(raw) as Partial<AppState>;
      const saved = { ...init, ...parsed, rules: { ...init.rules, ...parsed.rules } };
      if (saved.board.length === SLOT_COUNT) return saved;
    }
  } catch {
    // 保存できない環境では初期状態で始める
  }
  return initialAppState();
}

function saveState(app: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(app));
  } catch {
    // 保存できなくても計算はできる
  }
}

let app = loadState();
let result: SolveResult | null = null;
let solving = false;
let solveError = "";
let worker: Worker | null = null;
let requestId = 0;
let timer: number | undefined;
/** 交換を反映したあと、まだ手札に追加されていない「引いたカード」の枚数。 */
let pendingFresh = 0;

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("#app がない");

function update(next: AppState): void {
  app = next;
  // 古い結果の「反映」を押せないよう、再計算が終わるまで結果を消しておく
  result = null;
  solving = true;
  solveError = "";
  saveState(app);
  scheduleSolve();
  render();
}

function scheduleSolve(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(startSolve, 250);
}

function startSolve(): void {
  worker?.terminate();
  worker = null;
  result = null;
  solveError = "";
  const { state, overused } = toGameState(app);
  if (overused.length > 0) {
    solving = false;
    solveError = `枚数が多すぎるカードがあります: ${overused.map(cardLabel).join(", ")}（各ランク 4 枚、ジョーカー 4 枚）`;
    render();
    return;
  }
  if (state.players[state.turn].hand.length === 0 && !state.board.every((c) => c !== null)) {
    solving = false;
    solveError = `${PLAYER_NAMES[state.turn]}の手札を入力してください。`;
    render();
    return;
  }
  if (state.board.every((c) => c !== null)) {
    solving = false;
    render();
    return;
  }
  solving = true;
  const w = new Worker(new URL("./solver/worker.ts", import.meta.url), { type: "module" });
  worker = w;
  const id = ++requestId;
  w.onmessage = (event: MessageEvent<SolveResponse>) => {
    if (event.data.id !== requestId) return;
    solving = false;
    if (event.data.ok) result = event.data.result;
    else solveError = event.data.error;
    w.terminate();
    if (worker === w) worker = null;
    render();
  };
  const request: SolveRequest = { id, state, rules: app.rules, timeLimitMs: app.timeLimitMs };
  w.postMessage(request);
  render();
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function cardChip(card: Card, extra = ""): string {
  const cls = card === JOKER ? "card joker" : "card";
  return `<span class="${cls} ${extra}">${cardLabel(card)}</span>`;
}

function renderBoard(): string {
  const board = boardCards(app);
  const slots = app.board
    .map((s, slot) => {
      const content =
        s === "empty"
          ? `<span class="slot-rank">${slotLabel(slot)}</span>`
          : cardChip(board[slot] ?? JOKER);
      return `<button type="button" class="slot slot-${s}" data-action="cycle-slot" data-slot="${slot}"
        title="${slotLabel(slot)}: クリックで 空き → カード → ジョーカー を切り替え">${content}</button>`;
    })
    .join("");
  return `
    <section class="panel">
      <div class="panel-head">
        <h2>盤面</h2>
        <button type="button" class="ghost" data-action="clear-board">盤面を空にする</button>
      </div>
      <p class="hint">スロットをクリックすると「空き → カード → ジョーカー」の順に切り替わります。</p>
      <div class="board">${slots}</div>
    </section>`;
}

function renderPlayer(id: PlayerId): string {
  const hand = app.hands[id];
  const isTurn = app.turn === id;
  const freshLeft = [...app.fresh];
  const chips = hand
    .map((card, i) => {
      const fi = isTurn ? freshLeft.indexOf(card) : -1;
      const fresh = fi >= 0;
      if (fresh) freshLeft.splice(fi, 1);
      return `<span class="hand-card">
          ${cardChip(card, fresh ? "fresh" : "")}
          <button type="button" class="chip-btn" data-action="remove-card" data-player="${id}" data-index="${i}" aria-label="${cardLabel(card)} を外す">×</button>
        </span>`;
    })
    .join("");
  const palette = PALETTE.map(
    (card) =>
      `<button type="button" class="pal ${card === JOKER ? "pal-joker" : ""}" data-action="add-card" data-player="${id}" data-card="${card}" ${
        hand.length >= app.rules.handSize ? "disabled" : ""
      }>${cardLabel(card)}</button>`,
  ).join("");
  return `
    <section class="panel player ${isTurn ? "active" : ""}">
      <div class="panel-head">
        <h2>${PLAYER_NAMES[id]}${isTurn ? '<span class="badge">手番</span>' : ""}</h2>
        <button type="button" class="ghost" data-action="set-turn" data-player="${id}" ${isTurn ? "disabled" : ""}>手番にする</button>
      </div>
      <div class="stats">
        <label>得点 <input type="number" step="1" value="${app.scores[id]}" data-action="score" data-player="${id}" /></label>
        <label>残り交換 <input type="number" min="0" max="4" step="1" value="${app.trades[id]}" data-action="trades" data-player="${id}" /></label>
      </div>
      <div class="hand">${chips || '<span class="empty">手札なし</span>'}</div>
      <div class="palette">${palette}</div>
      ${
        isTurn && app.fresh.length > 0
          ? `<p class="hint">点線のカードはこのターンに交換で引いたため、もう交換できません。</p>`
          : ""
      }
    </section>`;
}

function renderSettings(): string {
  const { deck } = toGameState(app).state;
  const discarded = app.discarded
    .map(
      (card, i) =>
        `<span class="hand-card">${cardChip(card)}<button type="button" class="chip-btn" data-action="remove-discard" data-index="${i}" aria-label="${cardLabel(card)} を外す">×</button></span>`,
    )
    .join("");
  const palette = PALETTE.map(
    (card) =>
      `<button type="button" class="pal small" data-action="add-discard" data-card="${card}">${cardLabel(card)}</button>`,
  ).join("");
  return `
    <details class="panel">
      <summary><h2>詳細設定</h2><span class="muted">山札の残り ${deckTotal(deck)} 枚</span></summary>
      <h3>捨て札（分かる範囲で）</h3>
      <p class="hint">捨てられたカードを入れると、山札から引ける確率に反映します。交換や手札の捨て直しを「反映」すると自動で入ります。</p>
      <div class="hand">${discarded || '<span class="empty">なし</span>'}</div>
      <div class="palette">${palette}</div>
      <h3>公式ページに書かれていないルール</h3>
      <label class="check"><input type="checkbox" data-action="rule-steal" ${app.rules.stealEndsTurn ? "checked" : ""} /> ジョーカーを奪うとターンが終わる</label>
      <label class="check"><input type="checkbox" data-action="rule-trade" ${app.rules.allowTradeWithoutPoints ? "checked" : ""} /> 得点が 0 でも交換できる（マイナスになる）</label>
      <label class="check"><input type="checkbox" data-action="rule-pass" ${app.rules.allowPassWithoutDiscard ? "checked" : ""} /> 置けるカードがないとき、手札を捨てずにパスできる</label>
      <h3>計算</h3>
      <label>計算時間 <select data-action="time">
        ${[500, 1000, 2000, 5000, 10000]
          .map(
            (ms) =>
              `<option value="${ms}" ${ms === app.timeLimitMs ? "selected" : ""}>${ms / 1000} 秒</option>`,
          )
          .join("")}
      </select></label>
      <p><button type="button" class="ghost danger" data-action="reset">すべてリセット</button></p>
    </details>`;
}

function renderResult(): string {
  const mover = PLAYER_NAMES[app.turn];
  let body: string;
  if (solveError) {
    body = `<p class="error">${escapeHtml(solveError)}</p>`;
  } else if (boardCards(app).every((c) => c !== null)) {
    const diff = app.scores[0] - app.scores[1];
    body = `<p>試合終了です。得点差 ${formatSigned(diff)}（${diff > 0 ? "自分の勝ち" : diff < 0 ? "相手の勝ち" : "引き分け"}）</p>`;
  } else if (solving || !result) {
    body = `<p class="muted">計算中…</p>`;
  } else if (result.actions.length === 0) {
    body = `<p class="muted">取れる行動がありません。</p>`;
  } else {
    const board = boardCards(app);
    const best = result.actions[0];
    const rows = result.actions
      .map((av, i) => {
        const gap = av.value - (best?.value ?? 0);
        return `<tr class="${i === 0 ? "best" : ""}">
          <td>${escapeHtml(describeAction(av.action, board))}</td>
          <td class="num">${formatSigned(av.value)}</td>
          <td class="num muted">${i === 0 ? "最善" : formatSigned(app.turn === 0 ? gap : -gap)}</td>
          <td><button type="button" class="ghost small" data-action="apply" data-index="${i}">反映</button></td>
        </tr>`;
      })
      .join("");
    body = `
      <div class="best-card">
        <div class="muted">${mover}の最善手</div>
        <div class="best-action">${escapeHtml(best ? describeAction(best.action, board) : "")}</div>
        <div>試合終了時の得点差（自分 − 相手）の期待値: <strong>${formatSigned(best?.value ?? 0)}</strong></div>
      </div>
      <table>
        <thead><tr><th>行動</th><th class="num">得点差の期待値</th><th class="num">最善との差</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="muted small">
        ${result.exact ? "試合終了まで読み切りました（厳密な期待値）。" : `${result.depth} ターン先まで読み、その先は評価関数で見積もっています（近似値）。`}
        探索局面 ${result.nodes.toLocaleString()}・${Math.round(result.elapsedMs)} ms
      </p>
      <p class="hint">「反映」を押すと盤面と得点を更新し、手番を進めます。引いたカードは手札に追加してください。</p>`;
  }
  const short = ([0, 1] as const).filter((id) => app.hands[id].length < app.rules.handSize);
  const warn =
    short.length > 0 && !solveError
      ? `<p class="hint">${short.map((id) => PLAYER_NAMES[id]).join("・")}の手札が ${app.rules.handSize} 枚未満です。引いたカードを追加すると正確になります。</p>`
      : "";
  return `<section class="panel result"><h2>おすすめの行動</h2>${warn}${body}</section>`;
}

function render(): void {
  if (!root) return;
  const focused = document.activeElement as HTMLElement | null;
  const focusKey = focused?.dataset.action
    ? `${focused.dataset.action}:${focused.dataset.player ?? ""}`
    : null;
  const detailsOpen = root.querySelector("details")?.open ?? false;
  root.innerHTML = `
    <header>
      <h1>ポルタウ ソルバー</h1>
      <p class="muted">盤面と両者の手札を入力すると、期待値が最も高い行動を計算します。</p>
    </header>
    <main>
      ${renderBoard()}
      <div class="players">${renderPlayer(1)}${renderPlayer(0)}</div>
      ${renderResult()}
      ${renderSettings()}
    </main>`;
  if (detailsOpen) root.querySelector("details")?.setAttribute("open", "");
  if (focusKey) {
    const [action, player] = focusKey.split(":");
    const sel = `[data-action="${action}"]${player ? `[data-player="${player}"]` : ""}`;
    root.querySelector<HTMLElement>(sel)?.focus();
  }
}

function num(el: HTMLElement, key: string): number {
  return Number(el.dataset[key]);
}

root.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-action]");
  if (!el || el instanceof HTMLInputElement || el instanceof HTMLSelectElement) return;
  const next = structuredClone(app);
  switch (el.dataset.action) {
    case "cycle-slot": {
      const slot = num(el, "slot");
      const order: SlotInput[] = ["empty", "card", "joker"];
      const cur = order.indexOf(next.board[slot] ?? "empty");
      next.board[slot] = order[(cur + 1) % order.length] ?? "empty";
      break;
    }
    case "clear-board":
      next.board = initialAppState().board;
      break;
    case "add-card": {
      const id = num(el, "player") as PlayerId;
      if (next.hands[id].length < next.rules.handSize) next.hands[id].push(num(el, "card"));
      break;
    }
    case "remove-card": {
      const id = num(el, "player") as PlayerId;
      const [card] = next.hands[id].splice(num(el, "index"), 1);
      if (id === next.turn && card !== undefined) {
        const fi = next.fresh.indexOf(card);
        if (
          fi >= 0 &&
          next.hands[id].filter((c) => c === card).length <
            next.fresh.filter((c) => c === card).length
        )
          next.fresh.splice(fi, 1);
      }
      break;
    }
    case "set-turn":
      next.turn = num(el, "player") as PlayerId;
      next.fresh = [];
      break;
    case "add-discard":
      next.discarded.push(num(el, "card"));
      break;
    case "remove-discard":
      next.discarded.splice(num(el, "index"), 1);
      break;
    case "apply": {
      const av = result?.actions[num(el, "index")];
      if (!av) return;
      const applied = applyToApp(app, av.action);
      // 交換で引くカードは、次に追加したものを「このターンに引いたカード」として扱う
      pendingFresh = av.action.kind === "trade" ? pendingFresh + 1 : 0;
      update(applied);
      return;
    }
    case "reset":
      if (!window.confirm("入力をすべて消しますか？")) return;
      update(initialAppState());
      return;
    default:
      return;
  }
  if (el.dataset.action === "add-card" && pendingFresh > 0 && num(el, "player") === next.turn) {
    next.fresh.push(num(el, "card"));
    pendingFresh--;
  }
  if (el.dataset.action === "set-turn") pendingFresh = 0;
  update(next);
});

root.addEventListener("change", (event) => {
  const el = event.target as HTMLInputElement | HTMLSelectElement;
  const next = structuredClone(app);
  switch (el.dataset.action) {
    case "score":
      next.scores[num(el, "player") as PlayerId] = Math.trunc(Number(el.value) || 0);
      break;
    case "trades":
      next.trades[num(el, "player") as PlayerId] = Math.min(
        4,
        Math.max(0, Math.trunc(Number(el.value) || 0)),
      );
      break;
    case "rule-steal":
      next.rules.stealEndsTurn = (el as HTMLInputElement).checked;
      break;
    case "rule-trade":
      next.rules.allowTradeWithoutPoints = (el as HTMLInputElement).checked;
      break;
    case "rule-pass":
      next.rules.allowPassWithoutDiscard = (el as HTMLInputElement).checked;
      break;
    case "time":
      next.timeLimitMs = Number(el.value);
      break;
    default:
      return;
  }
  update(next);
});

render();
scheduleSolve();
