// 等角高度渲染器：两条独立实现路径共用同一套 (d, seq, faceRank) 裁决。
//
// 策略 A「面光栅」：把三个可见面三角化，逐像素做深度缓冲；
//   代价是保留窗口大小的深度/归属数据，并承受重叠面的重复覆盖写入。
// 策略 B「射线求交」：对每个像素中心发射平行于 (1,1,1) 的空间直线，
//   用 slab 求每条线与各体的交点取 d 最大者；不需要整张深度缓冲，
//   但窗口变大时每个像素都要访问全部体（候选数 = 像素 × 体数）。
//
// 两条路径都以像素中心采样、地面都走 z=0 平面求交，因此输出必须像素级一致；
// 自测会在多场景/多尺寸下逐像素比对 owner 与 face，任何遍历顺序漂移都会被抓住。

import {
  FACE_RANK,
  boxScreenBounds,
  depthOf,
  groundCellAt,
  hexToRgba,
  pixelRay,
  shouldReplace,
  toRuntimeBoxes,
  worldToScreen,
  type BoxFaceId,
  type FragCandidate,
  type GroundSampler,
  type HeightBox,
  type HeightCamera,
  type HeightSceneData,
  type Rgba,
  type WorldPoint,
} from './height';

export type RenderStrategy = 'raster' | 'raycast';

/** 地面在归属缓冲中的标记（seq 取极大值：同深度时永远输给真实体，保证接合边不漏缝）。 */
export const GROUND_OWNER = -1;
export const EMPTY_OWNER = -2;
export const GROUND_FACE = 255;
const GROUND_SEQ = Number.MAX_SAFE_INTEGER;

const FACE_CODE: Record<BoxFaceId, number> = { top: 0, left: 1, right: 2 };
const FACE_BY_CODE: BoxFaceId[] = ['top', 'left', 'right'];

/** d 相等判定：共享棱上不同三角形插值出的 d 只有 ~1e-12 级浮点差，按等值走 rank 裁决。 */
function dEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-8 * (1 + Math.abs(a) + Math.abs(b));
}

/** 裁决的唯一入口：先 d（eps 等值），再稳定 seq，再面号 rank。 */
function pickWinner(cur: FragCandidate | null, cand: FragCandidate): boolean {
  if (!cur) return true;
  if (dEqual(cand.d, cur.d)) {
    if (cand.seq !== cur.seq) return cand.seq < cur.seq;
    return FACE_RANK[cand.face] < FACE_RANK[cur.face];
  }
  return shouldReplace(cur, cand);
}

export interface HeightRenderStats {
  strategy: RenderStrategy;
  width: number;
  height: number;
  boxCount: number;
  /** 窗口像素总数。 */
  pixelCount: number;
  /** 深度缓冲保留的元素数（光栅=W×H；射线=0，不保留整张深度）。 */
  depthEntries: number;
  /** 深度/归属/颜色缓冲占用字节数。 */
  frameBufferBytes: number;
  /** 最终被任意体覆盖的像素数。 */
  boxCoveredPixels: number;
  /** 地面（含背景）填充像素数。 */
  groundPixels: number;
  /** 光栅：通过三角形内包测试的片元候选数（含重叠面重复写入前的全部尝试）。 */
  fragmentCandidates: number;
  /** 光栅：实际发生的深度胜出写入次数（含覆盖写）。 */
  depthWrites: number;
  /** 射线：每像素对体的 slab 求交测试总数（经屏幕包围盒预筛选后实际访问的体数）。 */
  rayCandidateTests: number;
  /** 射线：被屏幕包围盒（轻量空间索引）剔除、未进入 slab 求交的体数。 */
  rayBboxSkipped: number;
  /** 射线：直线确实命中体的次数。 */
  rayHits: number;
  /** 地面采样次数（两策略都逐像素做一次 z=0 求交）。 */
  groundSamples: number;
  renderMs: number;
}

export interface HeightRenderResult {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** 每像素归属：体 seq / GROUND_OWNER / EMPTY_OWNER。 */
  owner: Int32Array;
  /** 每像素面号：0/1/2 或 GROUND_FACE。 */
  face: Uint8Array;
  /** 光栅策略保留的逐像素深度（射线策略为 null）。 */
  depth: Float32Array | null;
  stats: HeightRenderStats;
}

interface Vertex {
  u: number;
  v: number;
  d: number;
}

interface Triangle {
  a: Vertex;
  b: Vertex;
  c: Vertex;
  color: Rgba;
  seq: number;
  face: BoxFaceId;
}

function cornerVertex(b: HeightBox, index: number, cam: HeightCamera): Vertex {
  const corners: Array<[number, number, number]> = [
    [b.x, b.y, 0],
    [b.x1, b.y, 0],
    [b.x1, b.y1, 0],
    [b.x, b.y1, 0],
    [b.x, b.y, b.z1],
    [b.x1, b.y, b.z1],
    [b.x1, b.y1, b.z1],
    [b.x, b.y1, b.z1],
  ];
  const [x, y, z] = corners[index];
  const p = { x, y, z };
  const s = worldToScreen(p, cam);
  return { u: s.u, v: s.v, d: depthOf(p) };
}

/** 体的三个可见面 → 6 个三角形（顶面、左墙 y=y1、右墙 x=x1）。 */
function boxTriangles(b: HeightBox, cam: HeightCamera): Triangle[] {
  const v = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => cornerVertex(b, i, cam));
  const mk = (quad: number[], face: BoxFaceId, color: string): Triangle[] => {
    const c = hexToRgba(color);
    const t = (i: number, j: number, k: number): Triangle => ({ a: v[quad[i]], b: v[quad[j]], c: v[quad[k]], color: c, seq: b.seq, face });
    return [t(0, 1, 2), t(0, 2, 3)];
  };
  return [
    ...mk([4, 5, 6, 7], 'top', b.topColor),
    ...mk([3, 2, 6, 7], 'left', b.leftColor),
    ...mk([2, 1, 5, 6], 'right', b.rightColor),
  ];
}

function edge(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
}

/** 基于函数式 Map 的地面采样器（核心自测用；编辑器另有 ImageData 实现）。 */
export function createMapGroundSampler(
  rect: HeightSceneData['ground']['rect'],
  tilePx: number,
  cellColors: Map<string, Rgba>,
  background: string,
): GroundSampler {
  const bg = hexToRgba(background);
  return {
    rect,
    tilePx,
    background: () => bg,
    cellColor(x, y) {
      return cellColors.get(`${x},${y}`) ?? null;
    },
  };
}

abstract class FrameRenderer {
  readonly rgba: Uint8ClampedArray;
  readonly owner: Int32Array;
  readonly face: Uint8Array;
  depth: Float32Array | null = null;
  fragmentCandidates = 0;
  depthWrites = 0;
  rayCandidateTests = 0;
  rayBboxSkipped = 0;
  rayHits = 0;
  groundSamples = 0;
  boxCoveredPixels = 0;
  groundPixels = 0;

  constructor(readonly width: number, readonly height: number) {
    this.rgba = new Uint8ClampedArray(width * height * 4);
    this.owner = new Int32Array(width * height).fill(EMPTY_OWNER);
    this.face = new Uint8Array(width * height).fill(GROUND_FACE);
  }

  protected putColor(idx: number, c: Rgba): void {
    this.rgba[idx * 4] = c.r;
    this.rgba[idx * 4 + 1] = c.g;
    this.rgba[idx * 4 + 2] = c.b;
    this.rgba[idx * 4 + 3] = c.a;
  }

  /**
   * 逐像素地面：像素中心射线与 z=0 平面的交点。
   * 矩形内：写地面颜色并把归属置为 GROUND（光栅同时写深度）；
   * 矩形外：只铺背景色作为画布底色，归属保持 EMPTY、不写深度（点击应判定为 empty）。
   */
  paintGround(sampler: GroundSampler, cam: HeightCamera): void {
    const bg = sampler.background();
    for (let py = 0; py < this.height; py++) {
      for (let px = 0; px < this.width; px++) {
        const idx = py * this.width + px;
        const ray = pixelRay(px + 0.5, py + 0.5, cam);
        this.groundSamples++;
        const cell = groundCellAt(ray.base, sampler.rect);
        if (cell) {
          const color = sampler.cellColor(cell.x, cell.y) ?? bg;
          this.putColor(idx, color);
          this.owner[idx] = GROUND_OWNER;
          this.face[idx] = GROUND_FACE;
          this.groundPixels++;
          this.onGroundDepth(idx, depthOf(ray.base));
        } else {
          this.putColor(idx, bg);
        }
      }
    }
  }

  /** 光栅需要把地面深度写入深度缓冲；射线策略空实现。 */
  protected abstract onGroundDepth(idx: number, d: number): void;

  stats(strategy: RenderStrategy, boxCount: number, renderMs: number): HeightRenderStats {
    let depthEntries = 0;
    let frameBufferBytes = this.rgba.byteLength + this.owner.byteLength + this.face.byteLength;
    if (this.depth) {
      depthEntries = this.depth.length;
      frameBufferBytes += this.depth.byteLength;
    }
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] >= 0) this.boxCoveredPixels++;
    return {
      strategy,
      width: this.width,
      height: this.height,
      boxCount,
      pixelCount: this.width * this.height,
      depthEntries,
      frameBufferBytes,
      boxCoveredPixels: this.boxCoveredPixels,
      groundPixels: this.groundPixels,
      fragmentCandidates: this.fragmentCandidates,
      depthWrites: this.depthWrites,
      rayCandidateTests: this.rayCandidateTests,
      rayBboxSkipped: this.rayBboxSkipped,
      rayHits: this.rayHits,
      groundSamples: this.groundSamples,
      renderMs,
    };
  }
}

/** 策略 A：三角面光栅 + 窗口大小深度缓冲。 */
class RasterRenderer extends FrameRenderer {
  private cur: FragCandidate[];

  constructor(width: number, height: number) {
    super(width, height);
    this.depth = new Float32Array(width * height).fill(-Infinity);
    this.cur = new Array<FragCandidate | null>(width * height).fill(null) as FragCandidate[];
  }

  protected onGroundDepth(idx: number, d: number): void {
    this.depth![idx] = d;
    this.cur[idx] = { d, seq: GROUND_SEQ, face: 'top' };
  }

  render(boxes: HeightBox[], sampler: GroundSampler, cam: HeightCamera): void {
    this.paintGround(sampler, cam);
    for (const b of boxes) {
      for (const tri of boxTriangles(b, cam)) this.rasterTriangle(tri);
    }
  }

  private rasterTriangle(t: Triangle): void {
    const { a, b, c } = t;
    const area = edge(a.u, a.v, b.u, b.v, c.u, c.v);
    if (Math.abs(area) < 1e-12) return;
    const tol = 1e-9 * (1 + Math.abs(area));
    const minU = Math.max(0, Math.floor(Math.min(a.u, b.u, c.u)));
    const maxU = Math.min(this.width - 1, Math.ceil(Math.max(a.u, b.u, c.u)));
    const minV = Math.max(0, Math.floor(Math.min(a.v, b.v, c.v)));
    const maxV = Math.min(this.height - 1, Math.ceil(Math.max(a.v, b.v, c.v)));
    const sign = area > 0 ? 1 : -1;
    for (let py = minV; py <= maxV; py++) {
      for (let px = minU; px <= maxU; px++) {
        const su = px + 0.5;
        const sv = py + 0.5;
        const w0 = edge(b.u, b.v, c.u, c.v, su, sv);
        const w1 = edge(c.u, c.v, a.u, a.v, su, sv);
        const w2 = edge(a.u, a.v, b.u, b.v, su, sv);
        if (sign * w0 < -tol || sign * w1 < -tol || sign * w2 < -tol) continue;
        this.fragmentCandidates++;
        const d = (w0 * a.d + w1 * b.d + w2 * c.d) / area;
        const idx = py * this.width + px;
        const cand: FragCandidate = { d, seq: t.seq, face: t.face };
        if (pickWinner(this.cur[idx], cand)) {
          this.cur[idx] = cand;
          this.depth![idx] = d;
          this.owner[idx] = t.seq;
          this.face[idx] = FACE_CODE[t.face];
          this.putColor(idx, t.color);
          this.depthWrites++;
        }
      }
    }
  }
}

/** 策略 B：逐像素 (1,1,1) 射线 slab 求交，不保留整张深度缓冲。 */
class RaycastRenderer extends FrameRenderer {
  protected onGroundDepth(): void {
    // 射线策略不保存深度数组。
  }

  render(boxes: HeightBox[], sampler: GroundSampler, cam: HeightCamera): void {
    this.paintGround(sampler, cam);
    // 轻量空间索引：每个体的屏幕包围盒，逐像素先做 AABB 预筛选再 slab 求交。
    const bounds = boxes.map((b) => boxScreenBounds(b, cam));
    for (let py = 0; py < this.height; py++) {
      for (let px = 0; px < this.width; px++) {
        const idx = py * this.width + px;
        const su = px + 0.5;
        const sv = py + 0.5;
        const ray = pixelRay(su, sv, cam);
        let winner: FragCandidate | null = {
          d: depthOf(ray.base),
          seq: GROUND_SEQ,
          face: 'top',
        };
        for (let bi = 0; bi < boxes.length; bi++) {
          const bb = bounds[bi];
          if (su < bb.minU || su > bb.maxU || sv < bb.minV || sv > bb.maxV) {
            this.rayBboxSkipped++;
            continue;
          }
          const b = boxes[bi];
          this.rayCandidateTests++;
          // P(t) = base + t*(1,1,1) 与体 [x,x1]×[y,y1]×[0,z1] 的 slab 区间。
          const tMin = Math.max(b.x - ray.base.x, b.y - ray.base.y, -ray.base.z);
          const tMax = Math.min(b.x1 - ray.base.x, b.y1 - ray.base.y, b.z1 - ray.base.z);
          if (tMin > tMax + 1e-9) continue;
          this.rayHits++;
          // 观察者在 +(1,1,1) 一侧，取 d 最大的交点（沿射线的出口面）。
          const t = tMax;
          const hit: WorldPoint = {
            x: ray.base.x + t,
            y: ray.base.y + t,
            z: ray.base.z + t,
          };
          const face = exitFace(b, hit, t);
          const cand: FragCandidate = { d: depthOf(hit), seq: b.seq, face };
          if (pickWinner(winner, cand)) {
            winner = cand;
            this.owner[idx] = b.seq;
            this.face[idx] = FACE_CODE[face];
            this.putColor(idx, hexToRgba(face === 'top' ? b.topColor : face === 'left' ? b.leftColor : b.rightColor));
          }
        }
      }
    }
  }
}

/** 射线出口落在哪个上界面：哪个轴的上界提供了 tMax（并列时按面号 rank 取最优先）。 */
function exitFace(b: HeightBox, hit: WorldPoint, tMax: number): BoxFaceId {
  const eps = 1e-8 * (1 + Math.abs(tMax));
  const onTop = Math.abs(hit.z - b.z1) <= eps;
  const onLeft = Math.abs(hit.y - b.y1) <= eps; // y=y1 墙 → 屏幕左墙
  const onRight = Math.abs(hit.x - b.x1) <= eps; // x=x1 墙 → 屏幕右墙
  // rank: top(0) < left(1) < right(2)，与光栅共享棱裁决完全一致。
  if (onTop) return 'top';
  if (onLeft) return 'left';
  if (onRight) return 'right';
  // 数值边界兜底：按距离最近的上界面归类。
  const dTop = b.z1 - hit.z;
  const dLeft = b.y1 - hit.y;
  const dRight = b.x1 - hit.x;
  const m = Math.min(dTop, dLeft, dRight);
  if (m === dTop) return 'top';
  if (m === dLeft) return 'left';
  return 'right';
}

/** 渲染入口：两策略同参同采样，输出可逐像素比对。 */
export function renderHeight(
  scene: HeightSceneData,
  sampler: GroundSampler,
  width: number,
  height: number,
  strategy: RenderStrategy,
): HeightRenderResult {
  const boxes = toRuntimeBoxes(scene.boxes);
  const t0 = nowMs();
  if (strategy === 'raster') {
    const r = new RasterRenderer(width, height);
    r.render(boxes, sampler, scene.camera);
    return {
      width,
      height,
      rgba: r.rgba,
      owner: r.owner,
      face: r.face,
      depth: r.depth,
      stats: r.stats('raster', boxes.length, nowMs() - t0),
    };
  }
  const r = new RaycastRenderer(width, height);
  r.render(boxes, sampler, scene.camera);
  return {
    width,
    height,
    rgba: r.rgba,
    owner: r.owner,
    face: r.face,
    depth: null,
    stats: r.stats('raycast', boxes.length, nowMs() - t0),
  };
}

// 允许测试环境注入确定性时钟；默认走 performance.now（Node 18+ 也有）。
let clock: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
function nowMs(): number {
  return clock();
}
export function setHeightClock(fn: () => number): void {
  clock = fn;
}

// ---- 拾取：单像素射线，规则与画面裁决完全相同 ----

export interface HeightPickResult {
  kind: 'box' | 'ground' | 'empty';
  seq: number;
  boxId: string | null;
  face: BoxFaceId | null;
  /** 反算的世界交点。 */
  point: WorldPoint;
  d: number;
  /** 地面命中时所在格。 */
  cell: { x: number; y: number } | null;
}

/** 点击拾取：不使用二维包围框先到先得，而是复用渲染同款 (d,seq,rank) 裁决。 */
export function pickHeight(
  scene: HeightSceneData,
  sampler: GroundSampler,
  screenX: number,
  screenY: number,
): HeightPickResult {
  const boxes = toRuntimeBoxes(scene.boxes);
  const ray = pixelRay(screenX, screenY, scene.camera);
  const cell = groundCellAt(ray.base, sampler.rect);
  let winner: FragCandidate = { d: depthOf(ray.base), seq: GROUND_SEQ, face: 'top' };
  let winBox: HeightBox | null = null;
  let winPoint: WorldPoint = ray.base;
  let winFace: BoxFaceId | null = null;

  for (const b of boxes) {
    const tMin = Math.max(b.x - ray.base.x, b.y - ray.base.y, -ray.base.z);
    const tMax = Math.min(b.x1 - ray.base.x, b.y1 - ray.base.y, b.z1 - ray.base.z);
    if (tMin > tMax + 1e-9) continue;
    const hit: WorldPoint = {
      x: ray.base.x + tMax,
      y: ray.base.y + tMax,
      z: ray.base.z + tMax,
    };
    const face = exitFace(b, hit, tMax);
    const cand: FragCandidate = { d: depthOf(hit), seq: b.seq, face };
    if (pickWinner(winner, cand)) {
      winner = cand;
      winBox = b;
      winPoint = hit;
      winFace = face;
    }
  }

  if (winBox) {
    return {
      kind: 'box',
      seq: winBox.seq,
      boxId: winBox.id,
      face: winFace,
      point: winPoint,
      d: winner.d,
      cell: null,
    };
  }
  if (cell) {
    return {
      kind: 'ground',
      seq: GROUND_SEQ,
      boxId: null,
      face: null,
      point: ray.base,
      d: winner.d,
      cell,
    };
  }
  return { kind: 'empty', seq: EMPTY_OWNER, boxId: null, face: null, point: ray.base, d: winner.d, cell: null };
}

// ---- 基准测量：同场景多窗口尺寸，记录工作/内存随窗口的变化 ----

export interface HeightBenchmarkRow {
  width: number;
  height: number;
  raster: HeightRenderStats;
  raycast: HeightRenderStats;
  /** 两策略 owner/face 是否逐像素一致。 */
  identical: boolean;
  mismatchCount: number;
}

export function benchmarkHeight(
  scene: HeightSceneData,
  sampler: GroundSampler,
  sizes: Array<{ width: number; height: number }>,
): HeightBenchmarkRow[] {
  return sizes.map(({ width, height }) => {
    const raster = renderHeight(scene, sampler, width, height, 'raster');
    const raycast = renderHeight(scene, sampler, width, height, 'raycast');
    let mismatchCount = 0;
    for (let i = 0; i < raster.owner.length; i++) {
      if (raster.owner[i] !== raycast.owner[i] || raster.face[i] !== raycast.face[i]) mismatchCount++;
    }
    return { width, height, raster: raster.stats, raycast: raycast.stats, identical: mismatchCount === 0, mismatchCount };
  });
}

export function faceName(code: number): string {
  if (code === GROUND_FACE) return '地面';
  return FACE_BY_CODE[code] ?? '未知';
}
