type Point = { x: number; y: number };
type Badge = Point & { radius: number };
const axes = ["x","y"] as const;
const distance = (a: Point,b: Point) => Math.hypot(a.x-b.x,a.y-b.y);
const bound = (v: number) => Math.max(0,Math.min(100,v));
const inset = .01;

// 保序回归。相邻的编号被推到彼此另一侧时，合并违序的区间，按人数取均值。
// 留下少量原始间距，避免把不同列或排压成相同坐标。同坐标没有人为的先后次序。
function keepOrder(anchors: Point[], next: Point[], axis: "x" | "y") {
  const order = anchors.map((_,i)=>i).sort((i,j)=>
    anchors[i][axis]-anchors[j][axis] || next[i][axis]-next[j][axis]);
  const reserve = .05;
  const blocks: { mean: number; count: number }[] = [];
  for (const i of order) {
    let mean = next[i][axis]-reserve*anchors[i][axis], count = 1;
    while (blocks.length && blocks[blocks.length-1].mean>mean) {
      const prev = blocks.pop()!;
      mean = (prev.mean*prev.count+mean*count)/(prev.count+count);
      count += prev.count;
    }
    blocks.push({ mean,count });
  }
  let index = 0;
  for (const {mean,count} of blocks) for (let j=0;j<count;j++) {
    const i = order[index++];
    next[i][axis] = mean+reserve*anchors[i][axis];
  }
}

function arrange(anchors: Point[], px: number, radius: number) {
  const gap = (2*radius+1)/px, reach = (radius-inset)/px;
  let placed = anchors.map(p=>({ x:p.x,y:p.y,radius }));
  // 一轮中的所有推力都取自相同的圆心，避免数组前面的人抢先占位。
  for (let pass=0;pass<24;pass++) {
    const next = placed.map(p=>({...p}));
    let moved = false;
    for (let i=1;i<placed.length;i++) for (let j=0;j<i;j++) {
      const d = distance(placed[i],placed[j]);
      if (d<1e-8 || d>=gap-.001) continue;
      moved = true;
      for (const k of axes) {
        const push = (placed[i][k]-placed[j][k])*(gap-d)/(2*d);
        next[i][k] += push;
        next[j][k] -= push;
      }
    }
    if (!moved) break;
    for (const [i,p] of next.entries()) {
      const a = anchors[i], d = distance(p,a);
      for (const k of axes) p[k] = bound(d>reach ? a[k]+(p[k]-a[k])*reach/d : p[k]);
    }
    for (const k of axes) keepOrder(anchors,next,k);
    // 保序后如果有人超出可点范围，统一缩短位移。单独截断会重新翻转某一对。
    let scale = 1;
    for (let i=0;i<next.length;i++) {
      const d = distance(next[i],anchors[i]);
      if (d>reach) scale = Math.min(scale,reach/d);
    }
    for (const [i,p] of next.entries()) for (const k of axes)
      p[k] = bound(anchors[i][k]+(p[k]-anchors[i][k])*scale);
    placed = next;
  }
  return placed;
}

function clearer(anchors: Point[], original: Badge[], next: Badge[], px: number) {
  const closer = (b: Badge[],i: number,j: number) =>
    distance(anchors[i],b[i])+1e-6<distance(anchors[i],b[j]);
  for (let i=1;i<next.length;i++) for (let j=0;j<i;j++) {
    const gap = (b: Badge[])=>distance(b[i],b[j])*px/(2*b[i].radius);
    if (gap(next)<Math.min(.9,gap(original))-1e-6 ||
        (closer(original,i,j) && !closer(next,i,j)) ||
        (closer(original,j,i) && !closer(next,j,i))) return false;
  }
  return true;
}

/** 只处理散开后次序、可读性或点击归属有问题的编号。路线和实测位置保持原样。 */
export function orderedBadges(anchors: Point[], base: Badge[], px: number, radius: number) {
  if (radius<5.5 || anchors.some(p=>p.x<0 || p.x>100 || p.y<0 || p.y>100)) return base;
  const conflict = anchors.some((a,i)=>anchors.some((b,j)=>i!==j && (
    axes.some(k=>(a[k]-b[k])*(base[i][k]-base[j][k])<0) ||
    distance(base[i],base[j])*px < 1.8*radius ||
    distance(a,base[i])>distance(a,base[j])+1e-6)));
  if (!conflict) return base;
  const min = Math.max(5.5,2*radius/3);
  for (let step=0;step<=3;step++) {
    const next = arrange(anchors,px,radius-step*(radius-min)/3);
    if (clearer(anchors,base,next,px)) return next;
  }
  return base;
}
