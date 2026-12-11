/**
 * 公式サイトのポルタウのカード画像（https://www.warframe.com/images/promo/portau/）を
 * assets/cards/ に取ってくる。画像は Digital Extremes のものなのでリポジトリには入れない。
 *   pnpm cards
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

export const CARD_DIR = "assets/cards";
export const SUITS = ["core", "sun", "bloom", "moon"] as const;
/** ファイル名のランク → カード（0 = ジョーカー、1〜13 = A〜K）。 */
export const RANKS: Record<string, number> = {
  a: 1,
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
  "10": 10,
  jack: 11,
  queen: 12,
  king: 13,
  joker: 0,
};
const BASE_URL = "https://www.warframe.com/images/promo/portau/";

async function download(): Promise<void> {
  mkdirSync(CARD_DIR, { recursive: true });
  for (const suit of SUITS) {
    for (const rank of Object.keys(RANKS)) {
      const name = `${suit}-${rank}.png`;
      const path = `${CARD_DIR}/${name}`;
      if (existsSync(path)) continue;
      const res = await fetch(BASE_URL + name);
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
      writeFileSync(path, new Uint8Array(await res.arrayBuffer()));
      console.log(name);
    }
  }
}

if (import.meta.main) await download();
