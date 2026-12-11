import { applyAction, isGameOver, legalActions, placementPoints } from "../game/rules";
import { type Action, type Card, DEAD, type GameState, JOKER, type Rules } from "../game/types";

export interface ActionValue {
  action: Action;
  /** この行動を取ったときの、試合終了時の「自分の得点 − 相手の得点」の期待値。 */
  value: number;
}

export interface SolveResult {
  /** 手番のプレイヤーにとって良い順（自分の手番なら value の降順、相手の手番なら昇順）。 */
  actions: ActionValue[];
  /** 読んだ深さ（ターン数。自分と相手の手番をそれぞれ 1 と数える）。 */
  depth: number;
  /** 試合終了まで読み切った（評価関数を使っていない）なら true。 */
  exact: boolean;
  nodes: number;
  elapsedMs: number;
}

export interface SolveOptions {
  timeLimitMs: number;
  maxDepth?: number;
  /** いま考えている手番で読む交換の回数（ルール上は 1 ターンに最大 4 回）。省略時は局面で決める。 */
  rootTradeLimit?: number;
  /** 2 ターン目以降で 1 ターンに読む交換の回数。省略時は局面で決める。 */
  otherTradeLimit?: number;
}

class Timeout extends Error {}

function isDeadRank(board: readonly (Card | null)[], card: Card): boolean {
  if (card === JOKER || card === DEAD) return false;
  const placed = board[card - 1];
  return placed !== null && placed !== undefined && placed !== JOKER;
}

/** 置くことも奪うこともできないランクを DEAD にまとめ、手札を並べ替えて状態を正規化する。 */
export function canonicalize(state: GameState): GameState {
  const { board } = state;
  const mapCard = (c: Card) => (isDeadRank(board, c) ? DEAD : c);
  const deck = [...state.deck];
  for (let c = 1; c < DEAD; c++) {
    if (isDeadRank(board, c) && (deck[c] ?? 0) > 0) {
      deck[DEAD] = (deck[DEAD] ?? 0) + (deck[c] ?? 0);
      deck[c] = 0;
    }
  }
  return {
    board,
    players: [
      { ...state.players[0], hand: state.players[0].hand.map(mapCard).sort((a, b) => a - b) },
      { ...state.players[1], hand: state.players[1].hand.map(mapCard).sort((a, b) => a - b) },
    ],
    turn: state.turn,
    deck,
    fresh: state.fresh.map(mapCard).sort((a, b) => a - b),
  };
}

function margin(state: GameState): number {
  return state.players[0].score - state.players[1].score;
}

/**
 * 読みを打ち切った局面の評価（これから先に増える得点差の見積もり）。
 * 手札のジョーカー・置けるカード・残りの交換回数と、手番側がすぐ置ける得点を少しずつ加点する。
 */
function heuristic(state: GameState): number {
  let v = 0;
  for (const id of [0, 1] as const) {
    const sign = id === 0 ? 1 : -1;
    const p = state.players[id];
    let jokers = 0;
    let live = 0;
    for (const c of p.hand) {
      if (c === JOKER) jokers++;
      else if (c !== DEAD && state.board[c - 1] === null) live++;
    }
    v += sign * (1.2 * jokers + 0.4 * live + 0.2 * p.trades);
  }
  // 手番のプレイヤーは次にすぐ置けるので、いま置ける最高点の半分を見込む
  const mover = state.players[state.turn];
  let bestNow = 0;
  for (const c of mover.hand) {
    if (c === JOKER) {
      for (let slot = 0; slot < state.board.length; slot++) {
        if (state.board[slot] === null)
          bestNow = Math.max(bestNow, placementPoints(state.board, slot));
      }
    } else if (c !== DEAD && state.board[c - 1] === null) {
      bestNow = Math.max(bestNow, placementPoints(state.board, c - 1));
    }
  }
  v += (state.turn === 0 ? 1 : -1) * 0.5 * bestNow;
  return v;
}

interface MemoEntry {
  depth: number;
  value: number;
  exact: boolean;
}

const MEMO_LIMIT = 1_500_000;
/** 空きスロットがこの数以下なら終盤とみなし、交換を多めに読む。 */
const ENDGAME_EMPTY_SLOTS = 3;

export class Solver {
  private memo = new Map<string, MemoEntry>();
  private nodes = 0;
  private cut = false;
  /** 探索中の経路にある局面。パスの応酬で同じ局面に戻ったら、そこから先の得点差は 0 とみなす。 */
  private path = new Set<string>();
  private deadline = Number.POSITIVE_INFINITY;
  private rootTradeLimit = 1;
  private otherTradeLimit = 0;

  private readonly rules: Rules;

  constructor(rules: Rules) {
    this.rules = rules;
  }

  private key(s: GameState, rootTurn: boolean): string {
    const scoreKey = (id: 0 | 1) => {
      const p = s.players[id];
      // 得点は交換できるかどうかにしか効かないので、交換の残り回数で丸める
      return this.rules.allowTradeWithoutPoints ? 0 : Math.min(Math.max(p.score, 0), p.trades);
    };
    const board = s.board.map((c) => (c === null ? "." : c.toString(16))).join("");
    return [
      board,
      s.turn,
      rootTurn ? 1 : 0,
      s.players[0].hand.join(","),
      s.players[1].hand.join(","),
      s.players[0].trades,
      s.players[1].trades,
      scoreKey(0),
      scoreKey(1),
      s.fresh.join(","),
      s.deck.join(","),
    ].join("|");
  }

  /**
   * 探索する行動。読みの量を抑えるため、1 ターンに読む交換の回数を制限する。
   * 交換したら引いたカードを入力して計算し直せば、次の交換も検討できる。
   */
  private actions(s: GameState, rootTurn: boolean): Action[] {
    const actions = legalActions(s, this.rules);
    const limit = rootTurn ? this.rootTradeLimit : this.otherTradeLimit;
    if (s.fresh.length < limit) return actions;
    return actions.filter((a) => a.kind !== "trade");
  }

  /**
   * 行動の価値 = その行動で増える得点差 + その先の探索値（確率で重み付け）。
   * depth は残りのターン数で、手番が相手に移るたびに 1 減る。
   */
  private actionValue(s: GameState, action: Action, depth: number, rootTurn: boolean): number {
    const base = margin(s);
    const grouped = new Map<
      string,
      { p: number; state: GameState; gain: number; depth: number; rootTurn: boolean }
    >();
    for (const o of applyAction(s, action, this.rules)) {
      const next = canonicalize(o.state);
      const turnEnded = next.turn !== s.turn;
      const nextRoot = rootTurn && !turnEnded;
      const k = this.key(next, nextRoot);
      const prev = grouped.get(k);
      if (prev) prev.p += o.p;
      else
        grouped.set(k, {
          p: o.p,
          state: next,
          gain: margin(next) - base,
          depth: turnEnded ? depth - 1 : depth,
          rootTurn: nextRoot,
        });
    }
    let v = 0;
    for (const g of grouped.values()) {
      v += g.p * (g.gain + this.search(g.state, g.depth, g.rootTurn));
    }
    return v;
  }

  /** 正規化済みの局面から、これから先に増える得点差（自分 − 相手）の期待値を返す。 */
  private search(s: GameState, depth: number, rootTurn: boolean): number {
    if (isGameOver(s)) return 0;
    if (++this.nodes % 2048 === 0 && performance.now() > this.deadline) throw new Timeout();

    const k = this.key(s, rootTurn);
    if (this.path.has(k)) return 0;
    const hit = this.memo.get(k);
    if (hit && (hit.exact || hit.depth >= depth)) {
      if (!hit.exact) this.cut = true;
      return hit.value;
    }
    if (depth <= 0) {
      this.cut = true;
      return heuristic(s);
    }

    const outerCut = this.cut;
    this.cut = false;
    const maximize = s.turn === 0;
    let best = maximize ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
    this.path.add(k);
    try {
      for (const action of this.actions(s, rootTurn)) {
        const v = this.actionValue(s, action, depth, rootTurn);
        if (maximize ? v > best : v < best) best = v;
      }
    } finally {
      this.path.delete(k);
    }
    const exact = !this.cut;
    this.cut = outerCut || this.cut;

    if (this.memo.size > MEMO_LIMIT) this.memo.clear();
    this.memo.set(k, { depth, value: best, exact });
    return best;
  }

  solve(state: GameState, options: SolveOptions): SolveResult {
    const start = performance.now();
    this.deadline = start + options.timeLimitMs;
    this.nodes = 0;
    this.path.clear();
    const endgame = state.board.filter((c) => c === null).length <= ENDGAME_EMPTY_SLOTS;
    this.rootTradeLimit = options.rootTradeLimit ?? (endgame ? 4 : 1);
    this.otherTradeLimit = options.otherTradeLimit ?? (endgame ? 1 : 0);
    // 読みの条件が変わると置換表の値が使えない
    this.memo.clear();
    const maxDepth = options.maxDepth ?? 64;
    const base = margin(state);
    const canonical = canonicalize(state);
    this.path.add(this.key(canonical, true));

    // 表示用の行動は元の手札のカードで示し、死に札の交換のように同じ意味の行動はまとめる
    const rootActions: Action[] = [];
    const seen = new Set<string>();
    for (const action of legalActions(state, this.rules)) {
      const card = "card" in action ? action.card : -1;
      const mapped = card >= 0 && isDeadRank(state.board, card) ? DEAD : card;
      const sig = `${action.kind}:${mapped}:${"slot" in action ? action.slot : -1}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      rootActions.push(action);
    }
    const toCanonical = (a: Action): Action =>
      "card" in a && isDeadRank(state.board, a.card) ? { ...a, card: DEAD } : a;

    let result: ActionValue[] = rootActions.map((action) => ({ action, value: base }));
    let depth = 0;
    let exact = rootActions.length === 0;
    try {
      for (let d = 1; d <= maxDepth && !exact; d++) {
        this.cut = false;
        const values = rootActions.map((action) => ({
          action,
          value: base + this.actionValue(canonical, toCanonical(action), d, true),
        }));
        result = values;
        depth = d;
        exact = !this.cut;
      }
    } catch (e) {
      if (!(e instanceof Timeout)) throw e;
    }

    const sign = state.turn === 0 ? -1 : 1;
    result.sort((a, b) => sign * (a.value - b.value));
    return {
      actions: result,
      depth,
      exact,
      nodes: this.nodes,
      elapsedMs: performance.now() - start,
    };
  }
}

export function solve(state: GameState, rules: Rules, options: SolveOptions): SolveResult {
  return new Solver(rules).solve(state, options);
}
