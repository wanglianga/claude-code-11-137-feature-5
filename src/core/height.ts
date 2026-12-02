// 等角高度预览的纯逻辑核心（无 DOM 依赖，node:test 可直接执行）。
//
// 世界约定（题目硬性规定）：
//  - 轴对齐长方体底面占整数格矩形 [x, x+w) × [y, y+h)，z∈[0, height)，height 为正整数；
//  - 世界点投影：u = x - y，v = (x + y) / 2 - z，再统一缩放 s 与平移 (ou, ov)；
//  - 观察深度 d = x + y + z，越大越近；
//  - 像素裁决：先比 d（大者胜），d 相同再比“稳定对象号 seq”（seq 小者胜），
//    再相同比面号 rank（小者胜）。seq 只由数组下标派生，绝不依赖 Map/对象键遍历顺序，
//    因此重排数组以外的任何遍历顺序变化都不会让画面漂移。
//
// 与平面地形的关系：平面图层数组顺序只用于“地面纹理合成”，高度体的前后关系完全由
// d/seq/面号决定，不能按脚点或对象中心整体排序——否则大体量互相遮挡时必然画错。

import type { ProjectData, RegionRect } from './types';
import { uid } from './model';
import { cellKey } from './coords';

/**
 * 面身份；观察者位于 (1,1,1) 方向（d 越大越近），每个体只有三个可见面：
 * 顶面 z=height、屏幕左侧墙 y=y+h（法向 +y）、屏幕右侧墙 x=x+w（法向 +x）。
 * 底面与 x=x、y=y 两面背向观察者，永不参与渲染。
 */
export type BoxFaceId = 'top' | 'left' | 'right';

/** 单个面的不透明颜色（#rrggbb）；三个可见面各自独立身份。 */
export type HeightFaceId = 'top' | 'left' | 'right';

/** 轴对齐长方体：整数格底面 + 正整数高度 + 各面不透明颜色。 */
export interface HeightBoxData {
  id: string;
  /** 底面起点格 x（整数，可为负）。 */
  x: number;
  /** 底面起点格 y（整数，可为负）。 */
  y: number;
  /** 底面宽（正整数格）。 */
  w: number;
  /** 底面高（正整数格）。 */
  h: number;
  /** 体高（正整数）。 */
  height: number;
  /** 顶面不透明色。 */
  topColor: string;
  /** 屏幕左侧墙不透明色（世界面 y=y+h，法向 +y）。 */
  leftColor: string;
  /** 屏幕右侧墙不透明色（世界面 x=x+w，法向 +x）。 */
  rightColor: string;
  /** 用户可见名称（可选，默认按序号生成）。 */
  name?: string;
}

/** 地面合成设置：选定地图矩形 + 背景色（先铺不透明底，再按平面图层顺序叠纹理）。 */
export interface GroundSettings {
  rect: RegionRect;
  /** 不透明背景色 #rrggbb。 */
  background: string;
}

/** 等角相机：统一缩放与平移（投影后坐标系）。 */
export interface HeightCamera {
  /** 每个世界单位在输出上的像素（u、v 同向）。 */
  scale: number;
  offsetU: number;
  offsetV: number;
}

/** 可序列化的高度场景（随 ProjectData 一起保存）。 */
export interface HeightSceneData {
  boxes: HeightBoxData[];
  ground: GroundSettings;
  camera: HeightCamera;
}

/** 内部渲染用的不可变体描述（含稳定对象号）。 */
export interface HeightBox extends HeightBoxData {
  /** 稳定对象号：恒等于数组下标，裁决与拾取都用它而不是 id 字符串比较。 */
  seq: number;
  x1: number; // x + w
  y1: number; // y + h
  z1: number; // height
}

// ---- 颜色工具 ----

const HEX_RE = /^#?[0-9a-fA-F]{6}$/;

export function isValidHexColor(c: string): boolean {
  return typeof c === 'string' && HEX_RE.test(c.trim());
}

export function normalizeHex(c: string, fallback = '#888888'): string {
  const s = c.trim();
  if (HEX_RE.test(s)) return s.startsWith('#') ? s : `#${s}`;
  return fallback;
}

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function hexToRgba(hex: string, alpha = 255): Rgba {
  const s = normalizeHex(hex).slice(1);
  return {
    r: parseInt(s.slice(0, 2), 16),
    g: parseInt(s.slice(2, 4), 16),
    b: parseInt(s.slice(4, 6), 16),
    a: alpha,
  };
}

// ---- 校验与构造 ----

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

/** 校验一份高度体输入（坐标允许负数；w/h/height 必须是正整数）。返回清洗后的副本。 */
export function validateBox(input: Partial<HeightBoxData>): HeightBoxData {
  if (!isInt(input.x) || !isInt(input.y)) {
    throw new Error('高度体底面起点 x/y 必须是整数（可为负）');
  }
  if (!isInt(input.w) || !isInt(input.h) || input.w <= 0 || input.h <= 0) {
    throw new Error('高度体底面宽高必须是正整数');
  }
  if (!isInt(input.height) || input.height <= 0) {
    throw new Error('高度体高度必须是正整数');
  }
  for (const k of ['topColor', 'leftColor', 'rightColor'] as const) {
    if (!isValidHexColor(String(input[k] ?? ''))) {
      throw new Error(`高度体 ${k} 必须是 #rrggbb 不透明颜色`);
    }
  }
  return {
    id: typeof input.id === 'string' && input.id ? input.id : uid('hbox'),
    x: input.x,
    y: input.y,
    w: input.w,
    h: input.h,
    height: input.height,
    topColor: normalizeHex(String(input.topColor)),
    leftColor: normalizeHex(String(input.leftColor)),
    rightColor: normalizeHex(String(input.rightColor)),
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : undefined,
  };
}

export function createBox(input: Partial<HeightBoxData>): HeightBoxData {
  return validateBox({
    x: 0,
    y: 0,
    w: 2,
    h: 2,
    height: 2,
    topColor: '#d98c5f',
    leftColor: '#a85f3a',
    rightColor: '#8a4a2c',
    ...input,
  });
}

/**
 * 把序列化数据转成带稳定序号与派生边界的内部体。
 * seq 是“稳定对象号”：由 id 的全局排序名次派生，与数组位置/遍历顺序无关——
 * 重排 boxes 数组或用不同顺序遍历，同一个体的 seq 不变，同深度裁决结果因此不漂移。
 */
export function toRuntimeBoxes(boxes: ReadonlyArray<HeightBoxData>): HeightBox[] {
  const idRank = new Map<string, number>(
    boxes.map((b) => b.id).sort().map((id, i) => [id, i]),
  );
  return boxes.map((b) => ({
    ...b,
    topColor: normalizeHex(b.topColor),
    leftColor: normalizeHex(b.leftColor),
    rightColor: normalizeHex(b.rightColor),
    seq: idRank.get(b.id) ?? 0,
    x1: b.x + b.w,
    y1: b.y + b.h,
    z1: b.height,
  }));
}

export function defaultGround(rect: RegionRect, background = '#202637'): GroundSettings {
  return { rect: { ...rect }, background: normalizeHex(background, '#202637') };
}

export function defaultCamera(): HeightCamera {
  return { scale: 22, offsetU: 0, offsetV: 0 };
}

export function createHeightScene(rect: RegionRect): HeightSceneData {
  return { boxes: [], ground: defaultGround(rect), camera: defaultCamera() };
}

/** 取工程的高度场景（旧工程没有该字段时按平面内容范围惰性创建并挂回工程）。 */
export function ensureHeightScene(project: ProjectData): HeightSceneData {
  if (project.heightScene) return project.heightScene;
  const bounds = safeContentBounds(project);
  const rect: RegionRect = bounds
    ? { x: bounds.minX, y: bounds.minY, w: bounds.maxX - bounds.minX + 1, h: bounds.maxY - bounds.minY + 1 }
    : { x: -8, y: -8, w: 16, h: 16 };
  const scene = createHeightScene(rect);
  project.heightScene = scene;
  return scene;
}

function safeContentBounds(project: ProjectData): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const layer of project.layers) {
    for (const key of Object.keys(layer.cells)) {
      const i = key.indexOf(',');
      const x = Number(key.slice(0, i));
      const y = Number(key.slice(i + 1));
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

// ---- 投影 / 反投影 / 深度 ----

export interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

export interface ScreenPoint {
  u: number;
  v: number;
}

/** 世界点 -> 投影坐标（未做缩放平移）。 */
export function projectWorld(p: WorldPoint): ScreenPoint {
  return { u: p.x - p.y, v: (p.x + p.y) / 2 - p.z };
}

/** 投影坐标 -> 输出像素（CSS 像素坐标，浮点）。 */
export function worldToScreen(p: WorldPoint, cam: HeightCamera): ScreenPoint {
  const q = projectWorld(p);
  return { u: q.u * cam.scale + cam.offsetU, v: q.v * cam.scale + cam.offsetV };
}

/** 观察深度：x+y+z，越大越近。 */
export function depthOf(p: WorldPoint): number {
  return p.x + p.y + p.z;
}

/**
 * 像素中心反算为投影坐标，再求过该点、平行于 (1,1,1) 的观察直线参数方程。
 * 直线 P(t) = base + t*(1,1,1)，其中 base 取 z=0 平面上的点：
 *   u = x-y，v = (x+y)/2  →  x = u/2 + v，y = v - u/2（z=0 时）。
 */
export function pixelRay(screenU: number, screenV: number, cam: HeightCamera): {
  base: WorldPoint;
  dir: WorldPoint;
} {
  const u = (screenU - cam.offsetU) / cam.scale;
  const v = (screenV - cam.offsetV) / cam.scale;
  return { base: { x: u / 2 + v, y: v - u / 2, z: 0 }, dir: { x: 1, y: 1, z: 1 } };
}

// ---- 面定义与裁决 ----

/**
 * 面号 rank：同深度裁决的最后一级。顺序固定且与遍历方向无关：
 * 0 顶面、1 左墙(y=y+h)、2 右墙(x=x+w)。
 * 共享棱上两面深度相同（如顶面与侧墙的交棱），rank 保证有唯一答案、不会漏缝或闪烁。
 */
export const FACE_RANK: Record<BoxFaceId, number> = {
  top: 0,
  left: 1,
  right: 2,
};

export const FACE_LABEL: Record<BoxFaceId, string> = {
  top: '顶面',
  left: '左墙 y=y+h',
  right: '右墙 x=x+w',
};

/** 用户可编辑的三面颜色对应到内部面。 */
export function faceColor(box: HeightBoxData, face: HeightFaceId): string {
  return face === 'top' ? box.topColor : face === 'left' ? box.leftColor : box.rightColor;
}

/**
 * 裁决键：严格按 (d 降序, seq 升序, faceRank 升序)。
 * 返回 true 表示候选 (cand) 应当取代当前获胜者 (cur)；cur 为 null 时直接获胜。
 * 这是光栅与射线两条路径共用的唯一裁决实现，保证二者像素级一致。
 */
export interface FragCandidate {
  d: number;
  seq: number;
  face: BoxFaceId;
}

export function shouldReplace(cur: FragCandidate | null, cand: FragCandidate): boolean {
  if (!cur) return true;
  if (cand.d !== cur.d) return cand.d > cur.d;
  if (cand.seq !== cur.seq) return cand.seq < cur.seq;
  return FACE_RANK[cand.face] < FACE_RANK[cur.face];
}

/** 体的 8 个角点（世界坐标）。 */
export function boxCorners(b: HeightBox): WorldPoint[] {
  const { x, y, x1, y1, z1 } = b;
  return [
    { x, y, z: 0 },
    { x: x1, y, z: 0 },
    { x: x1, y: y1, z: 0 },
    { x, y: y1, z: 0 },
    { x, y, z: z1 },
    { x: x1, y, z: z1 },
    { x: x1, y: y1, z: z1 },
    { x, y: y1, z: z1 },
  ];
}

/** 体在输出平面上的轴对齐包围盒（像素，整数化外扩，光栅扫描用）。 */
export function boxScreenBounds(b: HeightBox, cam: HeightCamera): { minU: number; minV: number; maxU: number; maxV: number } {
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const c of boxCorners(b)) {
    const s = worldToScreen(c, cam);
    if (s.u < minU) minU = s.u;
    if (s.v < minV) minV = s.v;
    if (s.u > maxU) maxU = s.u;
    if (s.v > maxV) maxV = s.v;
  }
  return { minU, minV, maxU, maxV };
}

// ---- 地面查询 ----

/**
 * 地面纹理合成后的只读查询接口。实现方先用背景色铺满不透明底，
 * 再按平面图层数组顺序（index 0 最底）把每个可见格的不透明颜色画到对应像素块。
 */
export interface GroundSampler {
  rect: RegionRect;
  /** 每格的地面像素边长。 */
  tilePx: number;
  /** 取世界格 (x,y) 的不透明颜色；矩形外或透明处返回 null（调用方回退背景色）。 */
  cellColor(x: number, y: number): Rgba | null;
  background(): Rgba;
}

/** 世界点（z=0 平面）落在地面矩形的哪个格；矩形外返回 null。 */
export function groundCellAt(p: WorldPoint, rect: RegionRect): { x: number; y: number } | null {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  if (x < rect.x || y < rect.y || x >= rect.x + rect.w || y >= rect.y + rect.h) return null;
  return { x, y };
}

/** 地面格中心世界点（用于射线命中地面后反算显示）。 */
export function groundCellCenter(x: number, y: number): WorldPoint {
  return { x: x + 0.5, y: y + 0.5, z: 0 };
}

// ---- 演示场景：高矮交错、投影重叠、紧贴 ----

/**
 * 构造题目要求的复杂同景：
 *  - 负坐标底面（验证负地图坐标）；
 *  - 高/矮交错且投影互相重叠的体（验证不能按脚点/中心排序）；
 *  - 多组紧贴/共享边的体（验证共享边不漏缝、同深度裁决稳定）；
 *  - 同深度相接面（两个同高且 x+y 相同的体共享一条竖直棱）。
 * 体的数组顺序刻意不按深度排列，以暴露“按遍历顺序绘制”的错误实现。
 */
export function createDemoHeightBoxes(): HeightBoxData[] {
  const raw: Array<[number, number, number, number, number, string, string, string]> = [
    // x, y, w, h, height, top, left, right
    // 前景高塔（d 大）压在后方矮台投影之上。
    [2, 2, 2, 2, 6, '#e8a45c', '#b46a34', '#8f4f26'],
    // 后方长矮台：被高塔遮挡中段。
    [-4, -2, 10, 3, 1, '#7fb069', '#5d8a4c', '#4a6f3c'],
    // 负坐标高台（负地图坐标）。
    [-8, -6, 3, 3, 4, '#6ea8d8', '#4d7eac', '#3b638a'],
    // 与负坐标高台紧贴（共享 x=-5 棱），同高 -> 共享竖直面上同深度相接。
    [-5, -6, 2, 3, 4, '#8f7ed8', '#6a59ad', '#53458a'],
    // 矮箱紧贴高塔右侧（共享 x=4 棱，高度不同 -> 棱上 d 相同 seq 不同）。
    [4, 2, 2, 2, 2, '#d86e8a', '#a84d66', '#853c50'],
    // 后方薄墙：长条大体量，验证大体积互相遮挡不能按中心排序。
    [-2, 6, 8, 1, 5, '#c9b458', '#9a8840', '#7a6b32'],
    // 前景小箱（d 最大之一），压在薄墙投影上。
    [1, 5, 1, 1, 3, '#5cd0c0', '#3da093', '#2f7f74'],
    // 远角低台（d 最小，应被任何重叠体遮挡）。
    [-10, -10, 4, 4, 1, '#9a93b8', '#746e8e', '#5b5670'],
    // 同深度相接面对：两体顶面同高且角点 (6,-2)/(6,-2) 相接。
    [6, -4, 2, 2, 2, '#d8d86e', '#a6a64d', '#83833c'],
    [4, -6, 2, 2, 2, '#8ed86e', '#66a64d', '#50833c'],
  ];
  return raw.map((r, i) =>
    createBox({
      id: uid('hbox'),
      x: r[0],
      y: r[1],
      w: r[2],
      h: r[3],
      height: r[4],
      topColor: r[5],
      leftColor: r[6],
      rightColor: r[7],
      name: `演示体 ${i + 1}`,
    }),
  );
}

/** 演示地面矩形（覆盖全部演示体与负坐标区域）。 */
export function demoHeightGround(): GroundSettings {
  return defaultGround({ x: -12, y: -12, w: 26, h: 22 }, '#232a3d');
}

/** 供平面编辑同步位置标记：高度体底面占用的格键集合。 */
export function boxCellKeys(b: HeightBoxData): string[] {
  const keys: string[] = [];
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) keys.push(cellKey(x, y));
  }
  return keys;
}
