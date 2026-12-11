import { describe, expect, it } from "vitest";
import { findCardBlobs } from "./detect";

const W = 1920;
const H = 1080;

/** 暗い背景の画面。 */
function blank(): Uint8Array {
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 20;
    data[i + 1] = 30;
    data[i + 2] = 40;
    data[i + 3] = 255;
  }
  return data;
}

function paint(data: Uint8Array, x: number, y: number, rgb: [number, number, number]): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  [data[i], data[i + 1], data[i + 2]] = rgb;
}

/**
 * 左上 (x0, y0)、幅 w・高さ h のカードを、下へ行くほど左へずらして（扇形の端で傾いて写ったように）描く。
 * 地の色は縁の border 画素だけで、内側は絵札の絵柄のように色を塗る。
 */
function faceCard(data: Uint8Array, x0: number, y0: number, w: number, h: number, shear: number) {
  const border = Math.round(w * 0.14);
  for (let v = 0; v < h; v++) {
    const left = Math.round(x0 - shear * v);
    for (let u = 0; u < w; u++) {
      const edge = u < border || u >= w - border || v < border || v >= h - border;
      paint(data, left + u, y0 + v, edge ? [230, 230, 225] : [150, 150, 40]);
    }
  }
}

describe("findCardBlobs", () => {
  it("扇形の端で大きく傾いた絵札も見つける", () => {
    const data = blank();
    faceCard(data, 1720, 472, 90, 124, 0.28);
    const blobs = findCardBlobs({ width: W, height: H, data });
    expect(blobs).toHaveLength(1);
    expect(blobs[0]?.x).toBeGreaterThan(1650);
  });

  it("細い光の筋はカードとみなさない", () => {
    const data = blank();
    for (let v = 0; v < 90; v++) {
      for (let u = 0; u < 6; u++)
        paint(data, 1300 + Math.round(v * 0.5) + u, 540 + v, [230, 230, 230]);
    }
    expect(findCardBlobs({ width: W, height: H, data })).toEqual([]);
  });
});
