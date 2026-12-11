import { legalActions } from "../game/rules";
import { type Action, type Card, JOKER, type PlayerId } from "../game/types";
import { type AppState, applyToApp, initialAppState, moveCard, toGameState } from "../ui/appState";

/** 画面から読み取った盤面（カードはすべて分かっているもの）。 */
export interface SeenState {
  board: (Card | null)[];
  hands: [Card[], Card[]];
  turn: PlayerId | null;
}

export interface SyncResult {
  app: AppState;
  /** 何が起きたと判断したか（画面に出す）。 */
  events: string[];
}

const NAMES = ["自分", "相手"] as const;

function boardOf(app: AppState): (Card | null)[] {
  return app.board.map((s, slot) => (s === "empty" ? null : s === "joker" ? JOKER : slot + 1));
}

/** 多重集合の差（a にあって b にないもの）。 */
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

function tryAction(app: AppState, action: Action): AppState | null {
  const legal = legalActions(toGameState(app).state, app.rules).some(
    (a) => JSON.stringify(a) === JSON.stringify(action),
  );
  return legal ? applyToApp(app, action) : null;
}

function label(card: Card): string {
  return card === JOKER
    ? "ジョーカー"
    : (["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"][card - 1] ?? "?");
}

/**
 * 読み取った画面と今の状態を比べて、起きたこと（置く・奪う・交換・ドロー・手番の交代）を
 * 順に当てはめる。当てはまらないところは画面に合わせて直接書き換える。
 */
export function syncSeen(prev: AppState, seen: SeenState): SyncResult {
  const events: string[] = [];
  let app: AppState = structuredClone(prev);
  const before = boardOf(app);
  const filledBefore = before.filter((c) => c !== null).length;
  const filledNow = seen.board.filter((c) => c !== null).length;

  // 盤面のカードが減った: 新しい試合とみなす
  if (filledNow < filledBefore) {
    app = { ...initialAppState(), rules: app.rules, timeLimitMs: app.timeLimitMs };
    events.push("盤面が減ったので新しい試合として読み込みました");
  }

  // 1. 盤面の変化（置く・奪う）
  const current = boardOf(app);
  for (let slot = 0; slot < 13; slot++) {
    const was = current[slot] ?? null;
    const now = seen.board[slot] ?? null;
    if (was === now || now === null) continue;
    const owner = ([app.turn, (1 - app.turn) as PlayerId] as const).find((p) =>
      app.hands[p].includes(now),
    );
    if (owner !== undefined) {
      if (owner !== app.turn) {
        app.turn = owner;
        app.fresh = [];
        app.pendingFresh = 0;
      }
      const kind = was === JOKER && now !== JOKER ? "steal" : "place";
      const next =
        was === null || kind === "steal" ? tryAction(app, { kind, card: now, slot }) : null;
      if (next) {
        app = next;
        events.push(
          kind === "steal"
            ? `${NAMES[owner]}が ${label(now)} でジョーカーを奪いました`
            : `${NAMES[owner]}が ${label(now)} を ${label(slot + 1)} に置きました`,
        );
        continue;
      }
    }
    // 手札から来たと分からないカード: 得点なしで盤面に置く（初期の 1 枚など）
    app.board[slot] = now === JOKER ? "joker" : "card";
    events.push(`${label(now)} を ${label(slot + 1)} に置きました（得点なし）`);
  }

  // 2. 手札の変化（交換・手札を捨てる・ドロー）
  for (const p of [app.turn, (1 - app.turn) as PlayerId] as const) {
    const removed = minus(app.hands[p], seen.hands[p]);
    const added = minus(seen.hands[p], app.hands[p]);
    if (removed.length === 0 && added.length === 0) continue;

    const turnPassed = seen.turn !== null && seen.turn !== p;
    if (
      p === app.turn &&
      removed.length > 0 &&
      removed.length === app.hands[p].length &&
      turnPassed
    ) {
      const next = tryAction(app, { kind: "discardHand" });
      if (next) {
        app = next;
        events.push(`${NAMES[p]}が手札を全部捨てました`);
      }
    } else if (p === app.turn) {
      for (const card of removed) {
        const next = tryAction(app, { kind: "trade", card });
        if (next) {
          app = next;
          events.push(`${NAMES[p]}が ${label(card)} を交換しました`);
        } else {
          app.hands[p] = minus(app.hands[p], [card]);
          app.discarded.push(card);
        }
      }
    } else {
      app.hands[p] = minus(app.hands[p], removed);
    }

    const drawn = minus(seen.hands[p], app.hands[p]);
    for (const card of drawn) {
      const r = moveCard(app, { type: "deck", card }, { type: "hand", player: p });
      if (r.ok) app = r.app;
      else app.hands[p].push(card);
    }
    if (drawn.length > 0) events.push(`${NAMES[p]}が ${drawn.map(label).join("・")} を引きました`);
  }

  // 3. 手番
  if (seen.turn !== null && seen.turn !== app.turn) {
    const next = tryAction(app, { kind: "pass" });
    app = next ?? { ...app, turn: seen.turn, fresh: [], pendingFresh: 0 };
    events.push(`${NAMES[seen.turn]}の手番になりました`);
  }
  return { app, events };
}
