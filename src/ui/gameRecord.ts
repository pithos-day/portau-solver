import { type Action, type Card, JOKER, type PlayerId, type Rules } from "../game/types";
import type { SolveResult } from "../solver/solver";
import type { AppState } from "./appState";

/** 1 手（または 1 回のドロー・手での修正）の記録。 */
interface MoveRecord {
  /** 何手目か（1 から）。 */
  n: number;
  t: string;
  player: PlayerId;
  kind: "place" | "steal" | "trade" | "discardHand" | "pass" | "draw" | "edit";
  card?: Card;
  slot?: number;
  /** この手で増えた得点（交換なら -1）。 */
  points: number;
  /** この手のあとの得点 [自分, 相手]。 */
  scores: [number, number];
  /** この手の直前にソルバーが勧めた手と、その期待値（得点差 自分 − 相手）。 */
  recommended?: { action: Action; value: number; depth: number; exact: boolean };
  /** 実際の手のソルバー上の期待値（候補にあった場合）。 */
  playedValue?: number;
  /** 手番側から見た損失（推奨手の期待値 − 実際の手の期待値。0 なら推奨どおり）。 */
  loss?: number;
}

export interface GameRecord {
  id: string;
  startedAt: string;
  endedAt?: string;
  rules: Rules;
  timeLimitMs: number;
  /** 記録を始めた時点の状態。 */
  initial: AppState;
  moves: MoveRecord[];
  result?: {
    scores: [number, number];
    winner: PlayerId | null;
    /** 推奨どおりに指した手の数 / 推奨があった手の数（プレイヤーごと）。 */
    followed: [number, number];
    recommended: [number, number];
    /** 損失の合計（プレイヤーごと）。 */
    totalLoss: [number, number];
  };
}

function filled(app: AppState): number {
  return app.board.filter((s) => s !== "empty").length;
}

function minus(a: readonly Card[], b: readonly Card[]): Card[] {
  const rest = [...b];
  const out: Card[] = [];
  for (const c of a) {
    const i = rest.indexOf(c);
    if (i >= 0) rest.splice(i, 1);
    else out.push(c);
  }
  return out;
}

type Step = Omit<MoveRecord, "n" | "t" | "scores" | "recommended" | "playedValue" | "loss">;

/** 2 つの状態の差から、何が起きたかを手の列に直す。 */
export function diffSteps(prev: AppState, next: AppState): Step[] {
  const steps: Step[] = [];
  const handLost: [Card[], Card[]] = [
    minus(prev.hands[0], next.hands[0]),
    minus(prev.hands[1], next.hands[1]),
  ];
  const handGot: [Card[], Card[]] = [
    minus(next.hands[0], prev.hands[0]),
    minus(next.hands[1], prev.hands[1]),
  ];
  let acted = false;

  for (let slot = 0; slot < 13; slot++) {
    const was = prev.board[slot];
    const now = next.board[slot];
    if (was === now || now === "empty") continue;
    const card: Card = now === "joker" ? JOKER : slot + 1;
    const player = ([prev.turn, (1 - prev.turn) as PlayerId] as const).find((p) =>
      handLost[p].includes(card),
    );
    if (player === undefined) {
      steps.push({ player: prev.turn, kind: "edit", card, slot, points: 0 });
      continue;
    }
    handLost[player] = minus(handLost[player], [card]);
    if (was === "joker") {
      handGot[player] = minus(handGot[player], [JOKER]);
      steps.push({ player, kind: "steal", card, slot, points: 0 });
    } else {
      steps.push({
        player,
        kind: "place",
        card,
        slot,
        points: next.scores[player] - prev.scores[player],
      });
    }
    acted = true;
  }

  for (const p of [0, 1] as const) {
    const usedTrades = prev.trades[p] - next.trades[p];
    if (
      handLost[p].length > 0 &&
      prev.hands[p].length > 0 &&
      next.hands[p].length === 0 &&
      handGot[p].length === 0
    ) {
      steps.push({ player: p, kind: "discardHand", points: 0 });
      handLost[p] = [];
      acted = true;
    } else if (usedTrades > 0) {
      for (const card of handLost[p].slice(0, usedTrades))
        steps.push({ player: p, kind: "trade", card, points: -1 });
      handLost[p] = handLost[p].slice(usedTrades);
      acted = true;
    }
    for (const card of handGot[p]) steps.push({ player: p, kind: "draw", card, points: 0 });
    for (const card of handLost[p]) steps.push({ player: p, kind: "edit", card, points: 0 });
  }

  if (!acted && prev.turn !== next.turn) steps.push({ player: prev.turn, kind: "pass", points: 0 });
  return steps;
}

function sameAction(a: Action, step: Step): boolean {
  if (a.kind !== step.kind) return false;
  if ("card" in a && a.card !== step.card) return false;
  if ("slot" in a && a.slot !== step.slot) return false;
  return true;
}

/** 試合の記録を作り、終わったら呼び出し側に渡す。 */
export class GameRecorder {
  private record: GameRecord | null = null;

  constructor(saved: GameRecord | null) {
    this.record = saved;
  }

  restore(record: GameRecord | null): void {
    this.record = record;
  }

  get current(): GameRecord | null {
    return this.record;
  }

  private start(app: AppState): GameRecord {
    const now = new Date().toISOString();
    this.record = {
      id: now.replace(/[:.]/g, "-").slice(0, 19),
      startedAt: now,
      rules: app.rules,
      timeLimitMs: app.timeLimitMs,
      initial: structuredClone(app),
      moves: [],
    };
    return this.record;
  }

  /**
   * 状態が変わるたびに呼ぶ。advice は prev の局面に対する計算結果（あれば）。
   * 試合が終わった（盤面が埋まった）ときは、完成した記録を返す。
   */
  onChange(prev: AppState, next: AppState, advice: SolveResult | null): GameRecord | null {
    if (filled(next) < filled(prev)) {
      // 盤面が減った（新しい試合を始めた・盤面を空にした）: 記録をやり直す
      this.start(next);
      return null;
    }
    const record = this.record ?? this.start(prev);
    if (record.result) {
      // 終わったあとの修正は記録しない。元に戻して盤面が空いたら、試合を続けたものとする
      if (filled(next) === 13) return null;
      record.result = undefined;
      record.endedAt = undefined;
    }
    const now = new Date().toISOString();
    const best = advice?.actions[0];
    let advised = false;
    for (const step of diffSteps(prev, next)) {
      const move: MoveRecord = {
        ...step,
        n: record.moves.length + 1,
        t: now,
        scores: [...next.scores] as [number, number],
      };
      const decision = step.kind !== "draw" && step.kind !== "edit";
      if (decision && advice && best && !advised && step.player === prev.turn) {
        advised = true;
        move.recommended = {
          action: best.action,
          value: best.value,
          depth: advice.depth,
          exact: advice.exact,
        };
        const played = advice.actions.find((a) => sameAction(a.action, step));
        if (played) {
          move.playedValue = played.value;
          const sign = step.player === 0 ? 1 : -1;
          move.loss = Math.round(sign * (best.value - played.value) * 1000) / 1000;
        }
      }
      record.moves.push(move);
    }

    if (filled(next) === 13 && filled(prev) < 13) {
      const followed: [number, number] = [0, 0];
      const recommended: [number, number] = [0, 0];
      const totalLoss: [number, number] = [0, 0];
      for (const m of record.moves) {
        if (!m.recommended) continue;
        recommended[m.player]++;
        if (m.loss === 0) followed[m.player]++;
        totalLoss[m.player] += m.loss ?? 0;
      }
      const [a, b] = next.scores;
      record.endedAt = now;
      record.result = {
        scores: [a, b],
        winner: a > b ? 0 : b > a ? 1 : null,
        followed,
        recommended,
        totalLoss: [Math.round(totalLoss[0] * 1000) / 1000, Math.round(totalLoss[1] * 1000) / 1000],
      };
      return record;
    }
    return null;
  }
}
