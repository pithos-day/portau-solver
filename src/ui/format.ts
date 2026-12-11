import { cardLabel, slotLabel } from "../game/cards";
import { placementPoints } from "../game/rules";
import { type Action, type Card, JOKER } from "../game/types";

function name(card: Card): string {
  return card === JOKER ? "ジョーカー" : cardLabel(card);
}

export function describeAction(action: Action, board: readonly (Card | null)[]): string {
  switch (action.kind) {
    case "place": {
      const pts = placementPoints(board, action.slot);
      if (action.card === JOKER)
        return `ジョーカーを ${slotLabel(action.slot)} に置く（+${pts}点）`;
      return `${cardLabel(action.card)} を置く（+${pts}点）`;
    }
    case "steal":
      return `${cardLabel(action.card)} で ${slotLabel(action.slot)} のジョーカーを奪う`;
    case "trade":
      return `${name(action.card)} を交換する（−1点）`;
    case "discardHand":
      return "手札を全部捨てて 4 枚引き直す";
    case "pass":
      return "パスする";
  }
}

export function formatSigned(v: number): string {
  const s = v.toFixed(2);
  return v > 0 ? `+${s}` : s;
}
