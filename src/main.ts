import "./style.css";
import { cardLabel, slotLabel } from "./game/cards";
import { deckTotal, legalActions } from "./game/rules";
import { type Action, type Card, JOKER, type PlayerId, SLOT_COUNT } from "./game/types";
import type { SolveResult } from "./solver/solver";
import type { SolveRequest, SolveResponse } from "./solver/worker";
import {
  type AppState,
  applyToApp,
  boardCards,
  type DragSource,
  type DropTarget,
  initialAppState,
  moveCard,
  toGameState,
} from "./ui/appState";
import { encode, markTargets, sameSource, setupDnd } from "./ui/dnd";
import { describeAction, formatSigned } from "./ui/format";
import { type GameRecord, GameRecorder } from "./ui/gameRecord";
import { logEvent, logGame } from "./ui/logger";
import { VisionController } from "./ui/vision";

const STORAGE_KEY = "portau-solver:state";
const PLAYER_NAMES = ["自分", "相手"] as const;
const DECK_ORDER: Card[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, JOKER];
const HISTORY_LIMIT = 200;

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
const history: AppState[] = [];
let selected: DragSource | null = null;
let status: { text: string; error: boolean } | null = null;
/** いまの局面の計算結果。再計算が始まると null に戻す。 */
let result: SolveResult | null = null;
/** 最後に表示した結果と、そのときの局面。再計算中はこれをグレーアウトして出しておく。 */
let shown: { result: SolveResult; app: AppState } | null = null;
let solveError = "";
let worker: Worker | null = null;
let requestId = 0;
let timer: number | undefined;

const RECORD_KEY = "portau-solver:record";
function loadRecord(): GameRecord | null {
  try {
    const raw = localStorage.getItem(RECORD_KEY);
    return raw ? (JSON.parse(raw) as GameRecord) : null;
  } catch {
    return null;
  }
}
function saveRecord(): void {
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(recorder.current));
  } catch {
    // 保存できなくても記録は続ける
  }
}
const recorder = new GameRecorder(loadRecord());
/** 元に戻すときに記録も戻せるよう、history と同じ長さで記録を残す。 */
const recordHistory: string[] = [];

const rootEl = document.querySelector<HTMLDivElement>("#app");
if (!rootEl) throw new Error("#app がない");
const root: HTMLDivElement = rootEl;

function resetSolve(): void {
  // 古い結果の「実行」を押せないよう、再計算が終わるまで result を外す（表示は shown で残す）
  result = null;
  solveError = "";
  scheduleSolve();
}

function update(next: AppState, message?: string): void {
  if (next === app) return;
  history.push(app);
  recordHistory.push(JSON.stringify(recorder.current));
  if (history.length > HISTORY_LIMIT) {
    history.shift();
    recordHistory.shift();
  }
  // result はまだ前の局面の計算結果なので、それを推奨手として記録する
  const finished = recorder.onChange(app, next, result);
  saveRecord();
  app = next;
  selected = null;
  status = message ? { text: message, error: false } : null;
  if (finished) {
    logGame(finished);
    logEvent("game-end", {
      id: finished.id,
      result: finished.result,
      moves: finished.moves.length,
    });
    status = {
      text: `${message ? `${message} / ` : ""}試合が終わりました。記録を保存しました`,
      error: false,
    };
  }
  logEvent("state", { message: message ?? null, app });
  saveState(app);
  resetSolve();
  render();
}

function undo(): void {
  const prev = history.pop();
  if (!prev) return;
  const savedRecord = recordHistory.pop();
  recorder.restore(savedRecord ? (JSON.parse(savedRecord) as GameRecord | null) : null);
  saveRecord();
  app = prev;
  selected = null;
  status = { text: "1 つ前の状態に戻しました", error: false };
  logEvent("undo", { app });
  saveState(app);
  resetSolve();
  render();
}

function showError(text: string): void {
  status = { text, error: true };
  logEvent("error", { text });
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
  const finished = state.board.every((c) => c !== null);
  if (overused.length > 0) {
    solveError = `枚数が多すぎるカードがあります: ${overused.map(cardLabel).join(", ")}（各ランク 4 枚、ジョーカー 4 枚）`;
  } else if (!finished && state.players[state.turn].hand.length === 0) {
    solveError = `${PLAYER_NAMES[state.turn]}の手札を山札から入れてください。`;
  }
  if (solveError || finished) {
    render();
    return;
  }
  const w = new Worker(new URL("./solver/worker.ts", import.meta.url), { type: "module" });
  worker = w;
  const id = ++requestId;
  const requestedApp = app;
  w.onmessage = (event: MessageEvent<SolveResponse>) => {
    if (event.data.id !== requestId) return;
    if (event.data.ok) {
      result = event.data.result;
      shown = { result, app: requestedApp };
      logEvent("solve", {
        app: requestedApp,
        depth: result.depth,
        exact: result.exact,
        nodes: result.nodes,
        ms: Math.round(result.elapsedMs),
        actions: result.actions.slice(0, 8),
      });
    } else {
      solveError = event.data.error;
    }
    w.terminate();
    if (worker === w) worker = null;
    render();
  };
  const request: SolveRequest = { id, state, rules: app.rules, timeLimitMs: app.timeLimitMs };
  w.postMessage(request);
}

function canDrop(source: DragSource, target: DropTarget): boolean {
  const r = moveCard(app, source, target);
  return r.ok && r.app !== app;
}

function drop(source: DragSource, target: DropTarget): void {
  const r = moveCard(app, source, target);
  if (r.ok) update(r.app, r.message);
  else showError(r.error);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function cardFace(card: Card): string {
  return card === JOKER
    ? `<span class="face joker-face">JOKER</span>`
    : `<span class="face">${cardLabel(card)}</span>`;
}

// ---- 中央: 盤面と手札 ----

function bestAction(): Action | null {
  return result?.actions[0]?.action ?? null;
}

function renderHand(id: PlayerId): string {
  const hand = app.hands[id];
  const isTurn = app.turn === id;
  const best = bestAction();
  const freshLeft = isTurn ? [...app.fresh] : [];
  let bestMarked = false;
  const cards = hand.map((card) => {
    const fi = freshLeft.indexOf(card);
    const fresh = fi >= 0;
    if (fresh) freshLeft.splice(fi, 1);
    const source: DragSource = { type: "hand", player: id, card };
    const isBest = !bestMarked && isTurn && !!best && "card" in best && best.card === card;
    if (isBest) bestMarked = true;
    const cls = [
      "card",
      card === JOKER ? "joker" : "",
      fresh ? "fresh" : "",
      sameSource(selected, source) ? "selected" : "",
      isBest ? "hint-best" : "",
    ].join(" ");
    const title = fresh ? "このターンに引いたカード（交換不可）" : "ドラッグして盤面や交換に出す";
    return `<div class="${cls}" data-src="${encode(source)}" data-hl="hand-${id}-${card}" title="${title}">${cardFace(card)}</div>`;
  });
  for (let i = hand.length; i < app.rules.handSize; i++) {
    cards.push(`<div class="card placeholder">${i === hand.length ? "引く" : ""}</div>`);
  }
  return `<div class="hand" data-drop="${encode({ type: "hand", player: id })}">${cards.join("")}</div>`;
}

function renderSeat(id: PlayerId): string {
  const isTurn = app.turn === id;
  const turnUi = isTurn
    ? '<span class="badge">手番</span>'
    : `<button type="button" class="ghost small" data-action="set-turn" data-player="${id}">手番にする</button>`;
  return `
    <div class="seat seat-${id} ${isTurn ? "active" : ""}">
      <div class="seat-info">
        <span class="seat-name">${PLAYER_NAMES[id]}</span>
        ${turnUi}
        <span class="spacer"></span>
        <label>得点 <input type="number" step="1" value="${app.scores[id]}" data-action="score" data-player="${id}" /></label>
        <label>交換残り <input type="number" min="0" max="4" step="1" value="${app.trades[id]}" data-action="trades" data-player="${id}" /></label>
      </div>
      ${renderHand(id)}
    </div>`;
}

function renderBoard(): string {
  const board = boardCards(app);
  const best = bestAction();
  const slots = app.board
    .map((s, slot) => {
      const target = encode({ type: "slot", slot });
      const isBest = !!best && "slot" in best && best.slot === slot;
      const label = `<span class="slot-rank">${slotLabel(slot)}</span>`;
      if (s === "empty") {
        return `<div class="slot ${isBest ? "hint-best" : ""}" data-drop="${target}" data-hl="slot-${slot}">${label}</div>`;
      }
      const card = board[slot] ?? JOKER;
      const source: DragSource = { type: "slot", slot };
      const cls = [
        "card",
        card === JOKER ? "joker" : "",
        sameSource(selected, source) ? "selected" : "",
      ].join(" ");
      return `<div class="slot filled ${isBest ? "hint-best" : ""}" data-drop="${target}" data-hl="slot-${slot}">
          <div class="${cls}" data-src="${encode(source)}" title="山札へドラッグすると盤面から外せます">${cardFace(card)}</div>
        </div>`;
    })
    .join("");
  return `<div class="board">${slots}</div>`;
}

function renderControls(): string {
  const actions = legalActions(toGameState(app).state, app.rules);
  const can = (kind: Action["kind"]) => actions.some((a) => a.kind === kind);
  return `
    <div class="controls">
      <div class="trade-zone" data-drop="${encode({ type: "discard" })}" data-hl="discard">
        <strong>交換</strong>（−1点）: ${PLAYER_NAMES[app.turn]}の手札をここへ
      </div>
      <button type="button" class="ghost" data-action="discard-hand" ${can("discardHand") ? "" : "disabled"}>手札を全部捨てる</button>
      <button type="button" class="ghost" data-action="pass" ${can("pass") ? "" : "disabled"}>パス</button>
      <button type="button" class="ghost" data-action="undo" ${history.length ? "" : "disabled"} title="Ctrl+Z">元に戻す</button>
    </div>`;
}

function nextStep(): string {
  const other = (1 - app.turn) as PlayerId;
  const short = (id: PlayerId) => app.rules.handSize - app.hands[id].length;
  const steps: string[] = [];
  if (app.board.every((s) => s === "empty")) steps.push("初期の 1 枚を山札から盤面へ");
  if (app.pendingFresh > 0)
    steps.push(
      `交換で引いたカードを山札から${PLAYER_NAMES[app.turn]}の手札へ（${app.pendingFresh} 枚）`,
    );
  if (short(other) > 0) steps.push(`${PLAYER_NAMES[other]}は山札から ${short(other)} 枚引く`);
  if (app.pendingFresh === 0 && short(app.turn) > 0)
    steps.push(`${PLAYER_NAMES[app.turn]}の手札を山札から入れる（あと ${short(app.turn)} 枚）`);
  if (steps.length) return `次: ${steps.join(" / ")}`;
  return `${PLAYER_NAMES[app.turn]}の番です。手札を盤面へドラッグしてください`;
}

function renderTable(): string {
  const msg = status
    ? `<div class="status ${status.error ? "error" : ""}">${escapeHtml(status.text)}</div>`
    : `<div class="status muted">${escapeHtml(nextStep())}</div>`;
  return `
    <section class="table">
      ${renderSeat(1)}
      ${renderBoard()}
      ${renderSeat(0)}
      ${renderControls()}
      ${msg}
    </section>`;
}

// ---- 左: 最善手 ----

/** 計算結果の一覧。live でなければ（再計算中の古い結果）操作できないようにする。 */
function renderMoves(result: SolveResult, app: AppState, live: boolean): string {
  if (result.actions.length === 0) return `<p class="muted">取れる行動がありません。</p>`;
  {
    const board = boardCards(app);
    const best = result.actions[0];
    const rows = result.actions
      .map((av, i) => {
        const gap = av.value - (best?.value ?? 0);
        return `<li class="move ${i === 0 ? "best" : ""}" data-row="${i}">
          <span class="move-name">${escapeHtml(describeAction(av.action, board))}</span>
          <span class="move-ev">${formatSigned(av.value)}</span>
          <span class="move-gap muted">${i === 0 ? "最善" : formatSigned(app.turn === 0 ? gap : -gap)}</span>
          <button type="button" class="ghost small" data-action="apply" data-index="${i}" ${live ? "" : "disabled"}>実行</button>
        </li>`;
      })
      .join("");
    const short = ([0, 1] as const).filter((id) => app.hands[id].length < app.rules.handSize);
    const warn =
      short.length > 0
        ? `<p class="hint">${short.map((id) => PLAYER_NAMES[id]).join("・")}の手札が ${app.rules.handSize} 枚未満のまま計算しています。</p>`
        : "";
    const depth = result.exact
      ? "試合終了まで読み切りました（厳密な期待値）。"
      : `${result.depth} ターン先まで読み、その先は評価関数で見積もった近似値です。`;
    return `
      <div class="best-card">
        <div class="muted small">${PLAYER_NAMES[app.turn]}の最善手</div>
        <div class="best-action">${escapeHtml(best ? describeAction(best.action, board) : "")}</div>
        <div class="small">得点差（自分 − 相手）の期待値 <strong>${formatSigned(best?.value ?? 0)}</strong></div>
      </div>
      ${warn}
      <div class="moves-head muted small"><span>行動</span><span>期待値</span><span>差</span><span></span></div>
      <ol class="moves">${rows}</ol>
      <p class="muted small">${depth} ${result.nodes.toLocaleString()} 局面・${Math.round(result.elapsedMs)} ms</p>`;
  }
}

/** 試合の記録から、推奨どおりに指せたかをまとめる。 */
function renderGameSummary(): string {
  const r = recorder.current?.result;
  if (!r) return "";
  const rows = ([0, 1] as const)
    .map(
      (id) =>
        `<li>${PLAYER_NAMES[id]}: 推奨どおり ${r.followed[id]} / ${r.recommended[id]} 手・期待値の損失 ${r.totalLoss[id].toFixed(2)}</li>`,
    )
    .join("");
  return `<ul class="small summary">${rows}</ul><p class="hint">手順と結果は logs/games/ に保存しました。</p>`;
}

function renderResult(): string {
  let body: string;
  let loading = false;
  if (solveError) {
    body = `<p class="error">${escapeHtml(solveError)}</p>`;
  } else if (boardCards(app).every((c) => c !== null)) {
    const diff = app.scores[0] - app.scores[1];
    const verdict = diff > 0 ? "自分の勝ち" : diff < 0 ? "相手の勝ち" : "引き分け";
    body = `<p>試合終了です。得点差 ${formatSigned(diff)}（${verdict}）</p>${renderGameSummary()}`;
  } else if (result) {
    body = renderMoves(result, app, true);
  } else {
    loading = true;
    body = shown
      ? renderMoves(shown.result, shown.app, false)
      : `<p class="muted">盤面と手札を入れると計算します。</p>`;
  }
  return `
    <aside class="side left ${loading ? "loading" : ""}" aria-busy="${loading}">
      <h2>おすすめの行動 <span class="spinner" aria-hidden="true"></span><span class="loading-label small">計算中…</span></h2>
      <div class="result-body">${body}</div>
    </aside>`;
}

// ---- 右: 山札・捨て札・設定 ----

function renderDeck(): string {
  const { deck } = toGameState(app).state;
  const cards = DECK_ORDER.map((card) => {
    const n = deck[card] ?? 0;
    const source: DragSource = { type: "deck", card };
    const cls = [
      "card",
      "deck-card",
      card === JOKER ? "joker" : "",
      n === 0 ? "gone" : "",
      sameSource(selected, source) ? "selected" : "",
    ].join(" ");
    const src = n > 0 ? `data-src="${encode(source)}"` : "";
    return `<div class="${cls}" ${src} title="${cardLabel(card)}: 残り ${n} 枚">${cardFace(card)}<span class="count">${n}</span></div>`;
  }).join("");
  const discarded = app.discarded.length
    ? app.discarded
        .map(
          (c) =>
            `<span class="mini ${c === JOKER ? "joker" : ""}">${c === JOKER ? "Jo" : cardLabel(c)}</span>`,
        )
        .join("")
    : '<span class="muted small">なし</span>';
  const popButton = app.discarded.length
    ? '<button type="button" class="ghost small" data-action="pop-discard">最後を山札へ戻す</button>'
    : "";
  const times = [500, 1000, 2000, 5000, 10000]
    .map(
      (ms) =>
        `<option value="${ms}" ${ms === app.timeLimitMs ? "selected" : ""}>${ms / 1000} 秒</option>`,
    )
    .join("");
  return `
    <aside class="side right">
      <div class="deck-zone" data-drop="${encode({ type: "deck" })}">
        <h2>山札 <span class="muted small">残り ${deckTotal(deck)} 枚</span></h2>
        <p class="hint">手札や盤面（初期の 1 枚）へドラッグ。間違えたカードはここへ戻せます。</p>
        <div class="deck">${cards}</div>
      </div>
      <div class="discard-pile" data-drop="${encode({ type: "discard" })}">
        <h3>捨て札 <span class="muted small">${app.discarded.length} 枚</span></h3>
        <div class="minis">${discarded}</div>
        ${popButton}
      </div>
      <details class="settings">
        <summary>設定</summary>
        <h3>公式ページに書かれていないルール</h3>
        <label class="check"><input type="checkbox" data-action="rule-steal" ${app.rules.stealEndsTurn ? "checked" : ""} /> ジョーカーを奪うとターンが終わる</label>
        <label class="check"><input type="checkbox" data-action="rule-trade" ${app.rules.allowTradeWithoutPoints ? "checked" : ""} /> 得点が 0 でも交換できる</label>
        <label class="check"><input type="checkbox" data-action="rule-pass" ${app.rules.allowPassWithoutDiscard ? "checked" : ""} /> 置けないとき捨てずにパスできる</label>
        <h3>計算時間</h3>
        <select data-action="time">${times}</select>
        <p><button type="button" class="ghost danger" data-action="reset">新しい試合を始める</button></p>
      </details>
    </aside>`;
}

function render(): void {
  const focused = document.activeElement as HTMLElement | null;
  const focusSel = focused?.dataset.action
    ? `[data-action="${focused.dataset.action}"]${focused.dataset.player ? `[data-player="${focused.dataset.player}"]` : ""}`
    : null;
  const settingsOpen = root.querySelector("details")?.open ?? false;
  root.innerHTML = `
    <header class="top">
      <h1>ポルタウ ソルバー</h1>
      <p class="muted small">山札から手札・盤面へカードをドラッグして試合を進めると、手番ごとに期待値の高い行動を計算します。タップで選んでから置き場所をタップしても動かせます。</p>
    </header>
    <div class="layout">
      ${renderResult()}
      <div class="center">
        ${renderTable()}
        ${vision.html()}
      </div>
      ${renderDeck()}
    </div>`;
  if (settingsOpen) root.querySelector("details")?.setAttribute("open", "");
  if (focusSel) root.querySelector<HTMLElement>(focusSel)?.focus();
  markTargets(root, selected, canDrop);
  vision.afterRender(root);
}

// ---- 操作 ----

const vision = new VisionController({
  getApp: () => app,
  apply: (next, message) => update(next, message),
});

setupDnd({
  root,
  canDrop,
  onDrop: drop,
  onReject: (source, target) => {
    const r = moveCard(app, source, target);
    if (!r.ok) showError(r.error);
  },
  onSelect: (source) => {
    selected = source;
    status = null;
    render();
  },
  getSelected: () => selected,
});

/** 行動の一覧にマウスを乗せたとき、使うカードと置き場所を光らせる。 */
function highlight(action: Action | undefined): void {
  for (const el of root.querySelectorAll(".hl")) el.classList.remove("hl");
  if (!action) return;
  const keys: string[] = [];
  if ("card" in action) keys.push(`hand-${app.turn}-${action.card}`);
  if ("slot" in action) keys.push(`slot-${action.slot}`);
  if (action.kind === "trade") keys.push("discard");
  for (const k of keys) root.querySelector(`[data-hl="${k}"]`)?.classList.add("hl");
}

root.addEventListener("mouseover", (event) => {
  const row = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
  highlight(row ? result?.actions[Number(row.dataset.row)]?.action : undefined);
});

function runAction(action: Action): void {
  const found = legalActions(toGameState(app).state, app.rules).find(
    (x) => JSON.stringify(x) === JSON.stringify(action),
  );
  if (!found) {
    showError("いまは取れない行動です");
    return;
  }
  const message = found.kind === "trade" ? "山札から 1 枚引いて手札に加えてください" : undefined;
  update(applyToApp(app, found), message);
}

root.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("button[data-action]");
  if (!el || vision.handleClick(el)) return;
  switch (el.dataset.action) {
    case "apply": {
      const av = result?.actions[Number(el.dataset.index)];
      if (av) runAction(av.action);
      break;
    }
    case "discard-hand":
      runAction({ kind: "discardHand" });
      break;
    case "pass":
      runAction({ kind: "pass" });
      break;
    case "undo":
      undo();
      break;
    case "set-turn": {
      const next = structuredClone(app);
      next.turn = Number(el.dataset.player) as PlayerId;
      next.fresh = [];
      next.pendingFresh = 0;
      update(next);
      break;
    }
    case "pop-discard": {
      const next = structuredClone(app);
      next.discarded.pop();
      update(next, "捨て札の最後の 1 枚を山札に戻しました");
      break;
    }
    case "reset":
      if (window.confirm("盤面・手札・得点を消して新しい試合を始めますか？（設定は残ります）")) {
        update({ ...initialAppState(), rules: app.rules, timeLimitMs: app.timeLimitMs });
      }
      break;
  }
});

root.addEventListener("change", (event) => {
  const el = event.target as HTMLInputElement | HTMLSelectElement;
  if (el instanceof HTMLInputElement && vision.handleChange(el)) return;
  const next = structuredClone(app);
  const player = Number(el.dataset.player) as PlayerId;
  switch (el.dataset.action) {
    case "score":
      next.scores[player] = Math.trunc(Number(el.value) || 0);
      break;
    case "trades":
      next.trades[player] = Math.min(4, Math.max(0, Math.trunc(Number(el.value) || 0)));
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

window.addEventListener("keydown", (event) => {
  if ((event.target as HTMLElement).closest("input, select")) return;
  if ((event.ctrlKey || event.metaKey) && event.key === "z") {
    event.preventDefault();
    undo();
  }
});

render();
scheduleSolve();
