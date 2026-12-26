import assert from "node:assert/strict";
import test from "node:test";

import {
  DANCER_COLOR_PALETTE,
  DEFAULT_DANCER_COLOR,
  ROUTE_COLOR_PALETTE,
  UNIDENTIFIED_DANCER_COLOR,
  applyDancerColor,
  dancerDisplayColor,
  dancerInkColor,
  dancerMarkerLabel,
  routeColorPicker,
} from "../src/utils/dancerAppearance";
import { STAGE_COLORS, STUDIO_COLORS } from "../src/constants/theme";
import type { Formation } from "../src/types/formation";

function formation(id: string, colors: Array<string | undefined>): Formation {
  return {
    formationId: id,
    name: id,
    videoTime: 0,
    dancers: colors.map((color, index) => ({
      id: index + 1,
      name: String(index + 1),
      x: 20 + index * 20,
      y: 50,
      color,
    })),
    isAIGenerated: false,
    isManuallyEdited: false,
  };
}

test("missing, blank, and invalid colors use one default blue", () => {
  for (const color of [undefined, "", "blue", "#123", "#GG0000"]) {
    assert.equal(
      dancerDisplayColor({ id: 1, name: "1", x: 50, y: 50, color }),
      DEFAULT_DANCER_COLOR,
    );
  }
  // 以前是 #2F80ED，白字压在上面只有 3.9:1（盲审第十轮 2.21）。
  assert.equal(DEFAULT_DANCER_COLOR, "#1F6FD6");
});

/** 对比度（WCAG），和产品里的算法分开写一遍。 */
function contrast(a: string, b: string): number {
  const light = (hex: string) => {
    const [r, g, blue] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** 两种颜色看起来差多少（CIE76，Lab 空间里的距离）。 */
function apart(a: string, b: string): number {
  const lab = (hex: string) => {
    const [r, g, blue] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * blue) / 0.95047, 0.2126 * r + 0.7152 * g + 0.0722 * blue, (0.0193 * r + 0.1192 * g + 0.9505 * blue) / 1.08883].map(f);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

// 盲审第十轮 2.21：黄色圆点上写白字，隔一米认不出是几号。
test("the number on a dot is readable on every colour a dot can have, old projects included", () => {
  // 以前色板里的六种还存在老作品里；没认出来的人是灰的；走位线的颜色也会当圆点颜色用。
  const former = ["#2F80ED", "#00A6A6", "#7B61FF", "#F2994A", "#EB5757", "#F2C94C"];
  const shown = (color: string) => dancerDisplayColor({ id: 1, name: "1", x: 50, y: 50, color });
  for (const fill of [...DANCER_COLOR_PALETTE.map((choice) => shown(choice.color)), ...former.map(shown), ...ROUTE_COLOR_PALETTE, UNIDENTIFIED_DANCER_COLOR]) {
    const ratio = contrast(fill, dancerInkColor(fill));
    assert.ok(ratio >= 4.5, `${fill} with ${dancerInkColor(fill)}: ${ratio.toFixed(2)}`);
  }
  assert.equal(dancerInkColor("#F2C94C"), STAGE_COLORS.markerHalo, "yellow gets dark ink");
  assert.equal(dancerInkColor(DEFAULT_DANCER_COLOR), STAGE_COLORS.markerText, "the default blue keeps white ink, like the tags on the video");
});

// 盲审第十轮 2.22：只有六种颜色，七个人必有两个撞色。
test("ten colours to choose from, far enough from each other, the stage floor, the yellow rings and the error red", () => {
  const colors = DANCER_COLOR_PALETTE.map((choice) => choice.color);
  assert.equal(new Set(colors).size, 10);
  assert.equal(new Set(DANCER_COLOR_PALETTE.map((choice) => choice.name)).size, 10, "each has its own name");
  assert.equal(colors[0], DEFAULT_DANCER_COLOR, "the colour everyone starts with can be chosen again");
  const taken = { "the yellow ring": STAGE_COLORS.uncertain, "the error red": STUDIO_COLORS.error, "the delete red": STUDIO_COLORS.errorFill, "the grey of a ? spot": UNIDENTIFIED_DANCER_COLOR };
  colors.forEach((color, index) => {
    for (const other of colors.slice(index + 1)) assert.ok(apart(color, other) >= 25, `${color} and ${other}: ${apart(color, other).toFixed(1)}`);
    for (const [what, value] of Object.entries(taken)) assert.ok(apart(color, value) >= 25, `${color} and ${what} ${value}: ${apart(color, value).toFixed(1)}`);
    assert.ok(contrast(color, STAGE_COLORS.floor) >= 3, `${color} stands out from the floor`);
  });
});

test("a project that stored the former blue shows the one blue there is now, and nobody is given a route colour somebody chose", () => {
  const dancer = (id: number, color?: string) => ({ id, name: String(id), x: 50, y: 50, color });
  assert.equal(dancerDisplayColor(dancer(1, "#2F80ED")), DEFAULT_DANCER_COLOR);
  const drawnFor = (color: string) => routeColorPicker([dancer(1, color)])(dancer(1, color));
  assert.equal(drawnFor("#2f80ed"), drawnFor(DEFAULT_DANCER_COLOR));
  const people = [dancer(1, "#FF6FB1"), dancer(2, "#4CD07D"), ...[3, 4, 5, 6].map((id) => dancer(id))];
  const picked = people.map(routeColorPicker(people));
  assert.equal(new Set(picked).size, 6, `${picked}`);
});

// 第十轮复查 2.5：选了深绿、棕、紫红、蓝的人，站定时预告的那条线（0.45 × 0.85 深）在台面上比没选颜色的人暗一大截。
test("a dark colour chosen for a dancer is drawn lighter as a route, about as clear as the automatic ones; the dot keeps the colour chosen", () => {
  const dancer = (color?: string, id = 1) => ({ id, name: String(id), x: 50, y: 50, color });
  const drawn = (color: string) => routeColorPicker([dancer(color)])(dancer(color));
  /** 画在台面上、只有这么深时实际看到的颜色。 */
  const faint = (color: string) => `#${[1, 3, 5].map((at) => {
    const [ink, floor] = [color, STAGE_COLORS.floor].map((hex) => parseInt(hex.slice(at, at + 2), 16));
    return Math.round(floor + (ink - floor) * 0.45 * 0.85).toString(16).padStart(2, "0");
  }).join("")}`;
  const seen = (color: string) => contrast(faint(color), STAGE_COLORS.floor);
  for (const { color } of DANCER_COLOR_PALETTE) {
    assert.ok(seen(drawn(color)) >= 1.75, `${color} drawn as ${drawn(color)}: ${seen(drawn(color)).toFixed(2)}`);
    assert.equal(dancerDisplayColor(dancer(color)), color);
    // 提亮以后也不会和没选颜色的人分到的那几种混在一起（同一个值的不会再分出去）。
    for (const other of ROUTE_COLOR_PALETTE) if (other !== color) {
      assert.ok(apart(drawn(color), other) >= Math.min(20, apart(color, other)) - 2, `${color} drawn as ${drawn(color)} against ${other}`);
    }
  }
  assert.ok(seen("#8F5A33") < 1.5, "what the brown line used to look like");
  for (const color of ["#4CD07D", "#8FD3FF", "#FF6FB1"]) assert.equal(drawn(color), color, "bright enough already: untouched");
  assert.equal(drawn("#000000").length, 7, "even black ends up as a line one can see");
});

test("valid six-digit colors are normalized and retained", () => {
  assert.equal(
    dancerDisplayColor({ id: 1, name: "1", x: 50, y: 50, color: "#00a6a6" }),
    "#00A6A6",
  );
});

test("one dancer color applies across formations without replacing unrelated objects", () => {
  const first = formation("f-1", [undefined, undefined]);
  const second = formation("f-2", [undefined, "#EB5757"]);
  const formations = [first, second];

  const updated = applyDancerColor(formations, 1, "#00a6a6");

  assert.notEqual(updated, formations);
  assert.equal(updated[0].dancers[0].color, "#00A6A6");
  assert.equal(updated[1].dancers[0].color, "#00A6A6");
  assert.equal(updated[0].dancers[1], first.dancers[1]);
  assert.equal(updated[1].dancers[1], second.dancers[1]);
  assert.equal(applyDancerColor(updated, 1, "#00A6A6"), updated);
  assert.equal(applyDancerColor(formations, 1, "not-a-color"), formations);
  assert.equal(applyDancerColor(formations, 99, "#00A6A6"), formations);
});

// 2026-11-23 盲审：给舞者起了名字反而比编号难认——三个字以上挤出圆点、糊成一条。
test("a name that does not fit inside the dot moves under it, and the dot keeps the number", () => {
  assert.deepEqual(dancerMarkerLabel({ id: 3, name: "3" }), { inside: "3", below: null });
  assert.deepEqual(dancerMarkerLabel({ id: 12, name: "12" }), { inside: "12", below: null });
  assert.deepEqual(dancerMarkerLabel({ id: 3, name: "" }), { inside: "3", below: null });
  assert.deepEqual(dancerMarkerLabel({ id: 3, name: "小红" }), { inside: "3", below: "小红" });
  assert.deepEqual(dancerMarkerLabel({ id: 3, name: "Amy" }), { inside: "3", below: "Amy" });
  assert.deepEqual(dancerMarkerLabel({ id: 3, name: "欧阳小明同学一二三" }), { inside: "3", below: "欧阳小明同…" },
    "a very long name is cut so it cannot run across the neighbours");
});
