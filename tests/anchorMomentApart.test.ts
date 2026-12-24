// 盲测第 2 轮 4.7：点名页写「这一刻大家分开了」，画面里红衣舞者正挡在紫衣舞者前面，两个框叠在一起。
// 挑时刻只保证「可点」（交并比不超过 0.25、谁的中心都不在别人框里），保证不了「分开了」；这里是说不说那半句的判断。
import assert from "node:assert/strict";
import test from "node:test";

import { everyoneApart } from "../src/cv/anchorChoice";

const box = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2 });
// 按截图量的六个框（归一化）：蓝、黄、紫、红、绿、白；紫在后、红在前，两个框上下叠了一段。
const BLUE = box(0.22, 0.37, 0.27, 0.64);
const YELLOW = box(0.275, 0.47, 0.34, 0.80);
const PURPLE = box(0.474, 0.37, 0.528, 0.68);
const RED = box(0.46, 0.54, 0.54, 0.93);
const GREEN = box(0.66, 0.47, 0.72, 0.80);
const WHITE = box(0.73, 0.37, 0.78, 0.64);

test("两个框叠着就不算「大家分开了」，哪怕这一刻按挑时刻的门槛是可点的", () => {
  const iou = (() => {
    const inter = (Math.min(PURPLE.x2, RED.x2) - Math.max(PURPLE.x1, RED.x1)) * (Math.min(PURPLE.y2, RED.y2) - Math.max(PURPLE.y1, RED.y1));
    const area = (b: typeof RED) => (b.x2 - b.x1) * (b.y2 - b.y1);
    return inter / (area(PURPLE) + area(RED) - inter);
  })();
  assert.ok(iou > 0 && iou <= 0.25, `截图里这一对的交并比 ${iou.toFixed(3)} 在可点门槛之内`);
  assert.equal(everyoneApart([BLUE, YELLOW, PURPLE, RED, GREEN, WHITE], 6), false);
});

test("框两两不相叠、该到的人都有框，才算分开了；框贴边不算叠", () => {
  const moved = box(0.56, 0.54, 0.64, 0.93);
  assert.equal(everyoneApart([BLUE, YELLOW, PURPLE, moved, GREEN, WHITE], 6), true);
  assert.equal(everyoneApart([box(0.1, 0.4, 0.2, 0.8), box(0.2, 0.4, 0.3, 0.8)], 2), true);
  // 少一个框：有人没被框出来（整个被挡住或出了画面），不能说大家分开了。
  assert.equal(everyoneApart([BLUE, YELLOW, PURPLE, GREEN, WHITE], 6), false);
  // 多出来的框（没划镜子线时的倒影、路人）不妨碍。
  assert.equal(everyoneApart([BLUE, YELLOW, PURPLE, moved, GREEN, WHITE, box(0.85, 0.1, 0.9, 0.3)], 6), true);
});
