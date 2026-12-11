import {
  type Action,
  CARD_KINDS,
  type Card,
  COPIES_PER_RANK,
  DEAD,
  type GameState,
  JOKER,
  JOKER_COUNT,
  type Outcome,
  type PlayerId,
  type Rules,
  SLOT_COUNT,
} from "./types";

/**
 * 空きスロットにカードを置いたときの得点。
 * 左右それぞれ最も近い埋まったスロットを探し、両側にあれば「挟まれている」とみなす。
 * - 挟まれていない: 2
 * - 挟まれていて左右の距離が違う: 4
 * - 挟まれていて左右の距離が等しい: 7
 */
export function placementPoints(board: readonly (Card | null)[], slot: number): number {
  let left = -1;
  for (let i = slot - 1; i >= 0; i--) {
    if (board[i] !== null) {
      left = i;
      break;
    }
  }
  let right = -1;
  for (let i = slot + 1; i < board.length; i++) {
    if (board[i] !== null) {
      right = i;
      break;
    }
  }
  if (left < 0 || right < 0) return 2;
  return slot - left === right - slot ? 7 : 4;
}

export function isGameOver(state: GameState): boolean {
  return state.board.every((c) => c !== null);
}

export function deckTotal(deck: readonly number[]): number {
  let total = 0;
  for (const n of deck) total += n;
  return total;
}

function countOf(cards: readonly Card[], card: Card): number {
  let n = 0;
  for (const c of cards) if (c === card) n++;
  return n;
}

function removeOne(cards: readonly Card[], card: Card): Card[] {
  const i = cards.indexOf(card);
  if (i < 0) throw new Error(`カード ${card} が見つからない`);
  return [...cards.slice(0, i), ...cards.slice(i + 1)];
}

function placeActions(state: GameState): Action[] {
  const { board } = state;
  const hand = state.players[state.turn].hand;
  const actions: Action[] = [];
  const seen = new Set<Card>();
  for (const card of hand) {
    if (seen.has(card)) continue;
    seen.add(card);
    if (card === JOKER) {
      for (let slot = 0; slot < SLOT_COUNT; slot++) {
        if (board[slot] === null) actions.push({ kind: "place", card, slot });
      }
    } else if (card !== DEAD && board[card - 1] === null) {
      actions.push({ kind: "place", card, slot: card - 1 });
    }
  }
  return actions;
}

export function legalActions(state: GameState, rules: Rules): Action[] {
  if (isGameOver(state)) return [];
  const player = state.players[state.turn];
  const { hand } = player;
  const places = placeActions(state);
  const actions: Action[] = [...places];

  const seen = new Set<Card>();
  for (const card of hand) {
    if (seen.has(card)) continue;
    seen.add(card);
    if (card !== JOKER && card !== DEAD && state.board[card - 1] === JOKER) {
      actions.push({ kind: "steal", card, slot: card - 1 });
    }
  }

  const canPay = rules.allowTradeWithoutPoints || player.score >= 1;
  if (player.trades > 0 && canPay && deckTotal(state.deck) > 0) {
    const tradable = new Set<Card>();
    for (const card of hand) {
      if (countOf(hand, card) > countOf(state.fresh, card)) tradable.add(card);
    }
    for (const card of [...tradable].sort((a, b) => a - b)) actions.push({ kind: "trade", card });
  }

  if (places.length === 0) {
    const canDiscard = hand.length > 0 && deckTotal(state.deck) > 0;
    if (canDiscard) actions.push({ kind: "discardHand" });
    if (!canDiscard || rules.allowPassWithoutDiscard) actions.push({ kind: "pass" });
  }
  return actions;
}

/** 山札から count 枚引いたときの結果を、引いたカードの組み合わせごとにまとめて列挙する。 */
export function drawOutcomes(
  deck: readonly number[],
  count: number,
): { p: number; cards: Card[]; deck: number[] }[] {
  let frontier = [{ p: 1, cards: [] as Card[], deck: [...deck] }];
  for (let k = 0; k < count; k++) {
    const merged = new Map<string, { p: number; cards: Card[]; deck: number[] }>();
    for (const node of frontier) {
      const total = deckTotal(node.deck);
      if (total === 0) {
        const key = node.cards.join(",");
        const prev = merged.get(key);
        if (prev) prev.p += node.p;
        else merged.set(key, { ...node });
        continue;
      }
      for (let card = 0; card < node.deck.length; card++) {
        const n = node.deck[card] ?? 0;
        if (n === 0) continue;
        const cards = [...node.cards, card].sort((a, b) => a - b);
        const key = cards.join(",");
        const p = (node.p * n) / total;
        const prev = merged.get(key);
        if (prev) {
          prev.p += p;
        } else {
          const nextDeck = [...node.deck];
          nextDeck[card] = n - 1;
          merged.set(key, { p, cards, deck: nextDeck });
        }
      }
    }
    frontier = [...merged.values()];
  }
  return frontier;
}

function cloneState(state: GameState): GameState {
  return {
    board: [...state.board],
    players: [
      { ...state.players[0], hand: [...state.players[0].hand] },
      { ...state.players[1], hand: [...state.players[1].hand] },
    ],
    turn: state.turn,
    deck: [...state.deck],
    fresh: [...state.fresh],
  };
}

/** 手番を終える。手札を handSize まで引き直してから相手に手番を渡す。 */
function endTurn(state: GameState, rules: Rules): Outcome[] {
  const me = state.turn;
  const need = Math.max(0, rules.handSize - state.players[me].hand.length);
  const finish = (s: GameState): GameState => {
    s.turn = (1 - me) as PlayerId;
    s.fresh = [];
    return s;
  };
  if (need === 0 || isGameOver(state)) return [{ p: 1, state: finish(state), drawn: [] }];
  return drawOutcomes(state.deck, need).map((o) => {
    const s = cloneState(state);
    s.deck = o.deck;
    s.players[me].hand.push(...o.cards);
    return { p: o.p, state: finish(s), drawn: o.cards };
  });
}

/** 行動を適用し、ドローによる分岐を確率つきで返す。 */
export function applyAction(state: GameState, action: Action, rules: Rules): Outcome[] {
  const s = cloneState(state);
  const me = s.turn;
  const player = s.players[me];
  switch (action.kind) {
    case "place": {
      player.score += placementPoints(s.board, action.slot);
      player.hand = removeOne(player.hand, action.card);
      s.board[action.slot] = action.card;
      return endTurn(s, rules);
    }
    case "steal": {
      player.hand = removeOne(player.hand, action.card);
      player.hand.push(JOKER);
      s.board[action.slot] = action.card;
      if (rules.stealEndsTurn) return endTurn(s, rules);
      return [{ p: 1, state: s, drawn: [] }];
    }
    case "trade": {
      player.score -= 1;
      player.trades -= 1;
      player.hand = removeOne(player.hand, action.card);
      return drawOutcomes(s.deck, 1).map((o) => {
        const next = cloneState(s);
        next.deck = o.deck;
        next.players[me].hand.push(...o.cards);
        next.fresh.push(...o.cards);
        return { p: o.p, state: next, drawn: o.cards };
      });
    }
    case "discardHand": {
      player.hand = [];
      return endTurn(s, rules);
    }
    case "pass":
      return endTurn(s, rules);
  }
}

/**
 * まだ見えていないカード（山札に残っているとみなすカード）の枚数を数える。
 * 56 枚（各ランク 4 枚 + ジョーカー 4 枚）から、盤面・両者の手札・既知の捨て札を引く。
 * 足りなくなったカードは overused に入れて返す。
 */
export function unseenDeck(
  board: readonly (Card | null)[],
  hands: readonly (readonly Card[])[],
  discarded: readonly Card[] = [],
): { deck: number[]; overused: Card[] } {
  const deck = new Array<number>(CARD_KINDS).fill(0);
  deck[JOKER] = JOKER_COUNT;
  for (let r = 1; r <= SLOT_COUNT; r++) deck[r] = COPIES_PER_RANK;
  const overused: Card[] = [];
  const take = (card: Card) => {
    if ((deck[card] ?? 0) > 0) deck[card] = (deck[card] ?? 0) - 1;
    else if (!overused.includes(card)) overused.push(card);
  };
  for (const c of board) if (c !== null) take(c);
  for (const hand of hands) for (const c of hand) take(c);
  for (const c of discarded) take(c);
  return { deck, overused };
}
