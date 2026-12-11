import { cardLabel, slotLabel } from "../game/cards";
import { legalActions, placementPoints, unseenDeck } from "../game/rules";
import {
  type Action,
  type Card,
  DEFAULT_RULES,
  type GameState,
  JOKER,
  type PlayerId,
  type Rules,
  SLOT_COUNT,
} from "../game/types";

type SlotInput = "empty" | "card" | "joker";

/** 画面で入力する盤面の情報。 */
export interface AppState {
  board: SlotInput[];
  hands: [Card[], Card[]];
  /** 手番のプレイヤーがこのターンに交換で引いたカード（交換できない）。 */
  fresh: Card[];
  /** 交換したあと、まだ山札から引いていない枚数。次に手番側の手札へ引いたカードを fresh にする。 */
  pendingFresh: number;
  scores: [number, number];
  trades: [number, number];
  turn: PlayerId;
  /** 捨てられたカード（山札から除く）。 */
  discarded: Card[];
  rules: Rules;
  timeLimitMs: number;
}

export function initialAppState(): AppState {
  return {
    board: new Array<SlotInput>(SLOT_COUNT).fill("empty"),
    hands: [[], []],
    fresh: [],
    pendingFresh: 0,
    scores: [0, 0],
    trades: [4, 4],
    turn: 0,
    discarded: [],
    rules: { ...DEFAULT_RULES },
    timeLimitMs: 2000,
  };
}

export function boardCards(app: AppState): (Card | null)[] {
  return app.board.map((s, slot) => (s === "empty" ? null : s === "joker" ? JOKER : slot + 1));
}

export interface Conversion {
  state: GameState;
  /** 56 枚の内訳を超えて入力されたカード。 */
  overused: Card[];
}

export function toGameState(app: AppState): Conversion {
  const board = boardCards(app);
  const { deck, overused } = unseenDeck(board, app.hands, app.discarded);
  const hand = app.hands[app.turn];
  const fresh = app.fresh.filter((c, i) => {
    const before = app.fresh.slice(0, i).filter((x) => x === c).length;
    return hand.filter((x) => x === c).length > before;
  });
  return {
    state: {
      board,
      players: [
        { hand: [...app.hands[0]], score: app.scores[0], trades: app.trades[0] },
        { hand: [...app.hands[1]], score: app.scores[1], trades: app.trades[1] },
      ],
      turn: app.turn,
      deck,
      fresh,
    },
    overused,
  };
}

function removeOne(cards: Card[], card: Card): Card[] {
  const i = cards.indexOf(card);
  return i < 0 ? cards : [...cards.slice(0, i), ...cards.slice(i + 1)];
}

function endTurn(app: AppState): void {
  app.turn = (1 - app.turn) as PlayerId;
  app.fresh = [];
  app.pendingFresh = 0;
}

/** 手札から 1 枚抜く。手番側の fresh からも、手札に残る枚数を超える分を外す。 */
function takeFromHand(app: AppState, player: PlayerId, card: Card): void {
  app.hands[player] = removeOne(app.hands[player], card);
  if (player !== app.turn) return;
  const left = app.hands[player].filter((c) => c === card).length;
  if (app.fresh.filter((c) => c === card).length > left) app.fresh = removeOne(app.fresh, card);
}

/**
 * 行動を盤面に反映する。ドローは分からないので、
 * 引いたカードはユーザーが山札から手札に移す。
 */
export function applyToApp(prev: AppState, action: Action): AppState {
  const app: AppState = structuredClone(prev);
  const me = app.turn;
  switch (action.kind) {
    case "place":
      app.scores[me] += placementPoints(boardCards(app), action.slot);
      takeFromHand(app, me, action.card);
      app.board[action.slot] = action.card === JOKER ? "joker" : "card";
      endTurn(app);
      break;
    case "steal":
      takeFromHand(app, me, action.card);
      app.hands[me].push(JOKER);
      app.board[action.slot] = "card";
      if (app.rules.stealEndsTurn) endTurn(app);
      break;
    case "trade":
      app.scores[me] -= 1;
      app.trades[me] -= 1;
      takeFromHand(app, me, action.card);
      app.discarded = [...app.discarded, action.card];
      app.pendingFresh += 1;
      break;
    case "discardHand":
      app.discarded = [...app.discarded, ...app.hands[me]];
      app.hands[me] = [];
      endTurn(app);
      break;
    case "pass":
      endTurn(app);
      break;
  }
  return app;
}

/** ドラッグ元。 */
export type DragSource =
  | { type: "deck"; card: Card }
  | { type: "hand"; player: PlayerId; card: Card }
  | { type: "slot"; slot: number };

/** ドロップ先。 */
export type DropTarget =
  | { type: "deck" }
  | { type: "hand"; player: PlayerId }
  | { type: "slot"; slot: number }
  | { type: "discard" };

export type MoveResult =
  | { ok: true; app: AppState; message?: string }
  | { ok: false; error: string };

const PLAYER_NAMES = ["自分", "相手"] as const;

function findAction(app: AppState, match: (a: Action) => boolean): Action | undefined {
  return legalActions(toGameState(app).state, app.rules).find(match);
}

/**
 * カードを動かす。ゲームの操作（置く・奪う・交換・ドロー）と、
 * 入力の修正（山札に戻す・初期配置）をまとめて扱う。
 */
export function moveCard(prev: AppState, from: DragSource, to: DropTarget): MoveResult {
  const app: AppState = structuredClone(prev);
  const deck = toGameState(app).state.deck;

  if (from.type === "deck") {
    if ((deck[from.card] ?? 0) <= 0)
      return { ok: false, error: `${cardLabel(from.card)} は山札に残っていません` };
    switch (to.type) {
      case "hand": {
        if (app.hands[to.player].length >= app.rules.handSize)
          return {
            ok: false,
            error: `${PLAYER_NAMES[to.player]}の手札はもう ${app.rules.handSize} 枚です`,
          };
        app.hands[to.player].push(from.card);
        if (to.player === app.turn && app.pendingFresh > 0) {
          app.fresh.push(from.card);
          app.pendingFresh -= 1;
        }
        return { ok: true, app };
      }
      case "slot": {
        if (app.board[to.slot] !== "empty")
          return { ok: false, error: "そのスロットは埋まっています" };
        if (from.card !== JOKER && from.card !== to.slot + 1)
          return {
            ok: false,
            error: `${cardLabel(from.card)} は ${slotLabel(to.slot)} のスロットに置けません`,
          };
        app.board[to.slot] = from.card === JOKER ? "joker" : "card";
        return { ok: true, app, message: "得点なしで盤面に置きました（初期配置）" };
      }
      case "discard":
        app.discarded.push(from.card);
        return { ok: true, app };
      case "deck":
        return { ok: true, app: prev };
    }
  }

  if (from.type === "hand") {
    const { player, card } = from;
    switch (to.type) {
      case "slot": {
        if (player !== app.turn) return { ok: false, error: `${PLAYER_NAMES[app.turn]}の手番です` };
        const action = findAction(
          app,
          (a) =>
            (a.kind === "place" || a.kind === "steal") && a.card === card && a.slot === to.slot,
        );
        if (!action)
          return { ok: false, error: `${cardLabel(card)} は ${slotLabel(to.slot)} に置けません` };
        return { ok: true, app: applyToApp(prev, action) };
      }
      case "discard": {
        if (player !== app.turn) return { ok: false, error: `${PLAYER_NAMES[app.turn]}の手番です` };
        const action = findAction(app, (a) => a.kind === "trade" && a.card === card);
        if (!action) return { ok: false, error: tradeError(app, card) };
        return {
          ok: true,
          app: applyToApp(prev, action),
          message: "山札から 1 枚引いて手札に加えてください",
        };
      }
      case "deck":
        takeFromHand(app, player, card);
        return { ok: true, app, message: "山札に戻しました（入力の修正）" };
      case "hand": {
        if (to.player === player) return { ok: true, app: prev };
        if (app.hands[to.player].length >= app.rules.handSize)
          return {
            ok: false,
            error: `${PLAYER_NAMES[to.player]}の手札はもう ${app.rules.handSize} 枚です`,
          };
        takeFromHand(app, player, card);
        app.hands[to.player].push(card);
        return { ok: true, app, message: "手札を移しました（入力の修正）" };
      }
    }
  }

  // 盤面のカード: 山札に戻すことだけできる（入力の修正）
  if (to.type === "deck" && from.type === "slot") {
    app.board[from.slot] = "empty";
    return { ok: true, app, message: "盤面から外しました（得点は変わりません）" };
  }
  return { ok: false, error: "盤面のカードは山札に戻すことだけできます" };
}

function tradeError(app: AppState, card: Card): string {
  const me = app.turn;
  if (app.trades[me] <= 0) return "交換の回数が残っていません";
  if (!app.rules.allowTradeWithoutPoints && app.scores[me] < 1) return "交換には 1 点必要です";
  if (app.fresh.includes(card)) return "このターンに引いたカードは交換できません";
  return `${cardLabel(card)} は交換できません`;
}
