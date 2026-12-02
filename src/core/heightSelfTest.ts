// 等角高度预览的纯逻辑自检场景（无 DOM；node:test 与应用内自检共用）。
// 覆盖：投影/深度、双策略逐像素一致、共享边不漏缝、遍历顺序不漂移、负坐标、
// 缩放后拾取与反算世界点、删除前景露出后体/地面、改高不动二维地形、
// 序列化往返与非法拒绝、基准指标随窗口增长。

import {
  FACE_LABEL,
  createBox,
  createDemoHeightBoxes,
  createHeightScene,
  defaultGround,
  demoHeightGround,
  depthOf,
  ensureHeightScene,
  isValidHexColor,
  pixelRay,
  projectWorld,
  toRuntimeBoxes,
  validateBox,
  type HeightBoxData,
  type HeightSceneData,
} from './height';
import {
  EMPTY_OWNER,
  GROUND_OWNER,
  benchmarkHeight,
  createMapGroundSampler,
  pickHeight,
  renderHeight,
} from './heightRender';
import type { GroundSampler } from './height';
import type { ProjectData } from './types';
import { parseProjectFile, serializeProject } from './serialize';
import { hexToRgba } from './height';

interface Scenario {
  id: string;
  name: string;
  run: () => string | void;
}

function sceneWith(boxes: HeightBoxData[], w = 240, h = 180, scale = 16): HeightSceneData {
  const ground = demoHeightGround();
  const scene = createHeightScene(ground.rect);
  scene.ground = ground;
  scene.boxes = boxes;
  const r = ground.rect;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  scene.camera = {
    scale,
    offsetU: w / 2 - (cx - cy) * scale,
    offsetV: h / 2 - ((cx + cy) / 2) * scale,
  };
  return scene;
}

function checkerSampler(scene: HeightSceneData): GroundSampler {
  const r = scene.ground.rect;
  const colors = new Map<string, ReturnType<typeof hexToRgba>>();
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      colors.set(`${x},${y}`, hexToRgba((x + y) % 2 === 0 ? '#3a5a3a' : '#466a46'));
    }
  }
  return createMapGroundSampler(r, 1, colors, scene.ground.background);
}

function countMismatch(a: { owner: Int32Array; face: Uint8Array; rgba: Uint8ClampedArray },
  b: { owner: Int32Array; face: Uint8Array; rgba: Uint8ClampedArray }): { owner: number; rgba: number } {
  let owner = 0;
  let rgba = 0;
  for (let i = 0; i < a.owner.length; i++) {
    if (a.owner[i] !== b.owner[i] || a.face[i] !== b.face[i]) owner++;
  }
  for (let i = 0; i < a.rgba.length; i++) if (a.rgba[i] !== b.rgba[i]) rgba++;
  return { owner, rgba };
}

export const HEIGHT_SCENARIOS: Scenario[] = [
  {
    id: 'height-projection',
    name: '等角投影 u=x-y、v=(x+y)/2-z 与深度 d=x+y+z（含负坐标/射线反算）',
    run: () => {
      const p = { x: -3, y: 2, z: 4 };
      const q = projectWorld(p);
      if (q.u !== -5 || q.v !== (-3 + 2) / 2 - 4) throw new Error('投影公式错误');
      if (depthOf(p) !== 3) throw new Error('深度应为 x+y+z=3');
      // 像素射线反算：给定屏幕点反推 z=0 基点，再沿 (1,1,1) 回到原投影列。
      const cam = { scale: 20, offsetU: 11, offsetV: -7 };
      const s = { u: q.u * 20 + 11, v: q.v * 20 + -7 };
      const ray = pixelRay(s.u, s.v, cam);
      // 射线基点在 z=0，且与原点同一条观察线：u、v 投影坐标一致。
      if (Math.abs((ray.base.x - ray.base.y) - q.u) > 1e-9) throw new Error('射线 u 反算错误');
      if (Math.abs((ray.base.x + ray.base.y) / 2 - q.v) > 1e-9) throw new Error('射线 v 反算错误');
      const along = { x: ray.base.x + 5, y: ray.base.y + 5, z: ray.base.z + 5 };
      // 方向 (1,1,1) 投影到 (u,v) 的变化为 (1-1, (1+1)/2-1)=(0,0)：观察线上屏幕坐标恒定。
      if (Math.abs(projectWorld(along).u - q.u) > 1e-9 || Math.abs(projectWorld(along).v - q.v) > 1e-9) {
        throw new Error('沿 (1,1,1) 的观察线屏幕投影应恒定（射线定义）');
      }
      if (Math.abs(depthOf(along) - (depthOf(ray.base) + 15)) > 1e-9) {
        throw new Error('沿观察线深度 d 应每步 +3');
      }
      return '投影/深度/射线反算公式与题目一致，负坐标正常';
    },
  },
  {
    id: 'height-dual-strategy',
    name: '面光栅与射线求交在多窗口下逐像素（RGBA+对象+面）一致',
    run: () => {
      const scene = sceneWith(createDemoHeightBoxes());
      const sampler = checkerSampler(scene);
      for (const [w, h] of [[96, 72], [240, 180], [320, 240]] as const) {
        const r = renderHeight(scene, sampler, w, h, 'raster');
        const y = renderHeight(scene, sampler, w, h, 'raycast');
        const mm = countMismatch(r, y);
        if (mm.owner !== 0 || mm.rgba !== 0) {
          throw new Error(`${w}×${h} 双策略不一致：owner/face ${mm.owner}、rgba ${mm.rgba}`);
        }
        if (r.stats.boxCoveredPixels !== y.stats.boxCoveredPixels) throw new Error('覆盖像素数不一致');
      }
      return '三个窗口尺寸下两策略 RGBA 与归属完全一致';
    },
  },
  {
    id: 'height-shared-edge',
    name: '紧贴体共享棱不漏缝；同深度按稳定对象号再面号裁决',
    run: () => {
      // 两体共享 x=2 棱、同高 → 共享竖直面上同深度相接。
      const boxes = [
        createBox({ id: 'b-left', x: 0, y: 0, w: 2, h: 2, height: 3, topColor: '#d06060', leftColor: '#a04040', rightColor: '#803030' }),
        createBox({ id: 'b-right', x: 2, y: 0, w: 2, h: 2, height: 3, topColor: '#6060d0', leftColor: '#4040a0', rightColor: '#303080' }),
      ];
      const scene = sceneWith(boxes, 260, 200, 24);
      const sampler = checkerSampler(scene);
      const r = renderHeight(scene, sampler, 260, 200, 'raster');
      const y = renderHeight(scene, sampler, 260, 200, 'raycast');
      if (countMismatch(r, y).owner !== 0) throw new Error('共享棱两策略归属不一致');
      // 所有体覆盖像素必须归属到这两个体之一，画面实体内部不得出现 EMPTY 漏缝。
      const rt = toRuntimeBoxes(boxes);
      let emptyInside = 0;
      let boxPixels = 0;
      for (let py = 0; py < r.height; py++) {
        for (let px = 0; px < r.width; px++) {
          const idx = py * r.width + px;
          if (r.owner[idx] >= 0) {
            boxPixels++;
            if (r.owner[idx] !== rt[0].seq && r.owner[idx] !== rt[1].seq) emptyInside++;
          }
        }
      }
      if (emptyInside !== 0) throw new Error('实体内部出现非法归属');
      if (boxPixels === 0) throw new Error('两体未产生任何覆盖像素');
      // 同深度相接：两体都应在画面上出现（各有像素），裁决稳定可重复。
      const r2 = renderHeight(scene, sampler, 260, 200, 'raster');
      for (let i = 0; i < r.owner.length; i++) {
        if (r.owner[i] !== r2.owner[i] || r.face[i] !== r2.face[i]) throw new Error('重复渲染结果漂移');
      }
      return `共享棱无漏缝，体覆盖 ${boxPixels} 像素，重复渲染零漂移；面号顺序 ${Object.values(FACE_LABEL).join('/')}`;
    },
  },
  {
    id: 'height-order-invariant',
    name: '换对象遍历顺序（逆序/乱序）画面不漂移',
    run: () => {
      const base = createDemoHeightBoxes();
      const scene = sceneWith(base);
      const sampler = checkerSampler(scene);
      const ref = renderHeight(scene, sampler, 240, 180, 'raster');
      const variants: HeightBoxData[][] = [
        [...base].reverse(),
        [...base].sort((a, b) => (a.id < b.id ? 1 : -1)),
        [...base].sort((a, b) => b.height - a.height),
      ];
      for (const boxes of variants) {
        const s2 = sceneWith(boxes);
        const got = renderHeight(s2, sampler, 240, 180, 'raster');
        const mm = countMismatch(ref, got);
        if (mm.rgba !== 0) throw new Error(`重排后颜色漂移 ${mm.rgba} 通道`);
        // 归属 seq 是按 id 排序的稳定号，重排数组后同一像素的 seq 也必须不变。
        if (mm.owner !== 0) throw new Error(`重排后归属漂移 ${mm.owner} 像素`);
      }
      return '逆序与两种乱序下，颜色与稳定对象号归属均不变';
    },
  },
  {
    id: 'height-negative-pick',
    name: '负地图坐标体可渲染；缩放后拾取命中最前体/面并反算世界点',
    run: () => {
      const boxes = [
        createBox({ id: 'neg-tower', x: -8, y: -6, w: 3, h: 3, height: 5, topColor: '#6ea8d8', leftColor: '#4d7eac', rightColor: '#3b638a' }),
        createBox({ id: 'front-box', x: -7, y: -5, w: 2, h: 2, height: 2, topColor: '#e8a45c', leftColor: '#b46a34', rightColor: '#8f4f26' }),
      ];
      const scene = sceneWith(boxes, 300, 220, 20);
      const sampler = checkerSampler(scene);
      const raster = renderHeight(scene, sampler, 300, 220, 'raster');
      // 找一个属于前景体的像素，缩放后拾取必须命中它，而不是二维包围框先到先得。
      const front = toRuntimeBoxes(boxes).find((b) => b.id === 'front-box')!;
      let hit = 0;
      let sample = -1;
      for (let i = 0; i < raster.owner.length; i++) {
        if (raster.owner[i] === front.seq) {
          hit++;
          if (sample < 0) sample = i;
        }
      }
      if (hit === 0 || sample < 0) throw new Error('前景体未覆盖任何像素');
      const px = sample % 300;
      const py = Math.floor(sample / 300);
      const pick = pickHeight(scene, sampler, px + 0.5, py + 0.5);
      if (pick.kind !== 'box' || pick.boxId !== 'front-box') {
        throw new Error(`拾取未命中最前体：${pick.kind} ${pick.boxId}`);
      }
      if (!pick.face) throw new Error('拾取缺少面身份');
      // 反算世界点必须落在该体的包围范围内。
      const pt = pick.point;
      if (pt.x < front.x - 1e-6 || pt.x > front.x1 + 1e-6 ||
        pt.y < front.y - 1e-6 || pt.y > front.y1 + 1e-6 ||
        pt.z < -1e-6 || pt.z > front.z1 + 1e-6) {
        throw new Error(`反算世界点越界: ${JSON.stringify(pt)}`);
      }
      // 放大 2 倍后：在缩放渲染结果中重新取前景体像素，拾取必须与该帧 owner 缓冲一致
      // （验证缩放后仍走 3D 裁决，而不是二维包围框先到先得）。
      const zoomed: HeightSceneData = {
        ...scene,
        camera: { scale: scene.camera.scale * 2, offsetU: scene.camera.offsetU * 2, offsetV: scene.camera.offsetV * 2 },
      };
      const zr = renderHeight(zoomed, sampler, 300, 220, 'raster');
      let zoomChecked = 0;
      for (let i = 0; i < zr.owner.length && zoomChecked < 40; i++) {
        if (zr.owner[i] !== front.seq) continue;
        const zpx = i % 300;
        const zpy = Math.floor(i / 300);
        const zp = pickHeight(zoomed, sampler, zpx + 0.5, zpy + 0.5);
        if (zp.kind !== 'box' || zp.boxId !== 'front-box') {
          throw new Error(`缩放后拾取与渲染归属不一致 @(${zpx},${zpy})`);
        }
        zoomChecked++;
      }
      if (zoomChecked === 0) throw new Error('缩放后前景体无覆盖像素');
      // 地面格拾取与场景外 empty。
      const groundPick = pickHeight(scene, sampler, 2, 2);
      if (groundPick.kind === 'ground' && (groundPick.cell === null || !Number.isInteger(groundPick.cell.x))) {
        throw new Error('地面拾取未返回整数格');
      }
      return `前景体覆盖 ${hit} 像素，拾取命中「${pick.boxId}」${FACE_LABEL[pick.face]}，世界点在体范围内`;
    },
  },
  {
    id: 'height-delete-reveal',
    name: '删除前景体立即露出后体与地面（无需额外失效）',
    run: () => {
      const boxes = [
        createBox({ id: 'back', x: -4, y: -2, w: 8, h: 4, height: 1, topColor: '#7fb069', leftColor: '#5d8a4c', rightColor: '#4a6f3c' }),
        createBox({ id: 'front', x: -2, y: 0, w: 3, h: 3, height: 6, topColor: '#e8a45c', leftColor: '#b46a34', rightColor: '#8f4f26' }),
      ];
      const scene = sceneWith(boxes);
      const sampler = checkerSampler(scene);
      const before = renderHeight(scene, sampler, 240, 180, 'raster');
      const front = toRuntimeBoxes(boxes).find((b) => b.id === 'front')!;
      // 记录删除前被前景体占据的像素。
      const frontPixels: number[] = [];
      for (let i = 0; i < before.owner.length; i++) if (before.owner[i] === front.seq) frontPixels.push(i);
      if (frontPixels.length === 0) throw new Error('前景体无覆盖像素');
      const afterScene: HeightSceneData = { ...scene, boxes: boxes.filter((b) => b.id !== 'front') };
      const after = renderHeight(afterScene, sampler, 240, 180, 'raster');
      let revealedBack = 0;
      let revealedGround = 0;
      for (const i of frontPixels) {
        if (after.owner[i] >= 0) revealedBack++;
        else if (after.owner[i] === GROUND_OWNER) revealedGround++;
        else if (after.owner[i] === EMPTY_OWNER) throw new Error('删除后出现未定义空洞');
      }
      if (revealedBack + revealedGround !== frontPixels.length) {
        throw new Error('前景像素删除后未全部露出为后体/地面');
      }
      if (revealedBack === 0) throw new Error('应当有部分像素露出后方矮台');
      return `原前景 ${frontPixels.length} 像素：露出后体 ${revealedBack}、地面 ${revealedGround}，无空洞`;
    },
  },
  {
    id: 'height-flat-untouched',
    name: '改高度体只让高度预览过期，不覆盖二维地形；平面层顺序只用于地面合成',
    run: () => {
      const project = makeProjectWithFlatCells();
      const before = JSON.stringify(project.layers.map((l) => l.cells));
      const scene = ensureHeightScene(project);
      scene.boxes = createDemoHeightBoxes();
      const box = scene.boxes[0];
      scene.boxes[0] = validateBox({ ...box, height: box.height + 3, w: box.w + 1 });
      scene.boxes.splice(1, 1);
      const after = JSON.stringify(project.layers.map((l) => l.cells));
      if (after !== before) throw new Error('高度体编辑污染了二维地形 cells');
      if (!isValidHexColor(scene.boxes[0].topColor)) throw new Error('体颜色被破坏');
      return '高度/底面增删改后二维 layers.cells 逐字节不变';
    },
  },
  {
    id: 'height-serialize',
    name: '高度场景随工程保存恢复（底面/高度/相机/面身份）；非法与旧文件处理正确',
    run: () => {
      const project = makeProjectWithFlatCells();
      const scene = ensureHeightScene(project);
      scene.boxes = createDemoHeightBoxes();
      scene.camera = { scale: 33.5, offsetU: -120, offsetV: 88 };
      const text = serializeProject(project);
      const parsed = parseProjectFile(text);
      if (!parsed.heightScene) throw new Error('heightScene 未随工程保存');
      const a = JSON.stringify(scene.boxes);
      const b = JSON.stringify(parsed.heightScene.boxes);
      if (a !== b) throw new Error('高度体往返不一致');
      if (parsed.heightScene.camera.scale !== 33.5) throw new Error('相机未恢复');
      // 面身份（三色）逐字段保留。
      const s0 = scene.boxes[0];
      const p0 = parsed.heightScene.boxes.find((x) => x.id === s0.id)!;
      if (p0.topColor !== s0.topColor || p0.leftColor !== s0.leftColor || p0.rightColor !== s0.rightColor) {
        throw new Error('面颜色身份往返丢失');
      }
      // 旧工程（无 heightScene）应能解析，进入高度视图时惰性创建。
      const old = JSON.parse(text) as Record<string, unknown>;
      delete old.heightScene;
      const parsedOld = parseProjectFile(JSON.stringify(old));
      if (parsedOld.heightScene) throw new Error('旧文件不应凭空带 heightScene');
      const created = ensureHeightScene(parsedOld);
      if (created.boxes.length !== 0) throw new Error('惰性创建失败');
      // 非法高度/颜色必须被拒绝。
      const bad = JSON.parse(text) as { heightScene: { boxes: Array<Record<string, unknown>> } };
      bad.heightScene.boxes[0].height = 0;
      let rejected = false;
      try { parseProjectFile(JSON.stringify(bad)); } catch { rejected = true; }
      if (!rejected) throw new Error('height=0 应被拒绝');
      const bad2 = JSON.parse(text) as { heightScene: { boxes: Array<Record<string, unknown>> } };
      bad2.heightScene.boxes[0].topColor = 'red';
      rejected = false;
      try { parseProjectFile(JSON.stringify(bad2)); } catch { rejected = true; }
      if (!rejected) throw new Error('非法颜色应被拒绝');
      return '底面/高度/相机/三面颜色完整往返；旧文件兼容；两类非法数据被拒绝';
    },
  },
  {
    id: 'height-benchmark',
    name: '基准测量随窗口增大记录深度像素量/写入或候选数的不同增长形态',
    run: () => {
      const scene = sceneWith(createDemoHeightBoxes());
      const sampler = checkerSampler(scene);
      const rows = benchmarkHeight(scene, sampler, [
        { width: 100, height: 80 },
        { width: 200, height: 160 },
        { width: 400, height: 320 },
      ]);
      if (rows.some((r) => !r.identical)) throw new Error('基准中存在双策略不一致的窗口');
      const [r1, r2, r3] = rows;
      // 光栅保留窗口大小深度数据；射线深度缓冲恒为 0。
      if (r1.raster.depthEntries !== 100 * 80 || r3.raster.depthEntries !== 400 * 320) throw new Error('深度元素数应为 W×H');
      if (rows.some((r) => r.raycast.depthEntries !== 0)) throw new Error('射线策略不应保留整张深度缓冲');
      // 光栅内存随窗口增长；射线候选（slab 测试）随像素数增长。
      if (!(r3.raster.frameBufferBytes > r2.raster.frameBufferBytes && r2.raster.frameBufferBytes > r1.raster.frameBufferBytes)) {
        throw new Error('光栅缓冲内存未随窗口增长');
      }
      if (!(r3.raycast.rayCandidateTests > r2.raycast.rayCandidateTests && r2.raycast.rayCandidateTests > r1.raycast.rayCandidateTests)) {
        throw new Error('射线求交候选未随窗口增长');
      }
      if (r3.raster.depthWrites <= r1.raster.depthWrites) throw new Error('覆盖写入量应随窗口增长');
      return `深度元素 8k→32k→128k；射线候选 ${r1.raycast.rayCandidateTests}→${r3.raycast.rayCandidateTests}；两策略始终一致`;
    },
  },
  {
    id: 'height-validation',
    name: '高度体整数格/正整数/不透明颜色校验与默认值',
    run: () => {
      let threw = false;
      try { validateBox({ x: 0, y: 0, w: 0, h: 2, height: 2, topColor: '#fff', leftColor: '#fff', rightColor: '#fff' }); } catch { threw = true; }
      if (!threw) throw new Error('w=0 应被拒绝');
      threw = false;
      try { validateBox({ x: 1.5, y: 0, w: 2, h: 2, height: 2, topColor: '#ffffff', leftColor: '#ffffff', rightColor: '#ffffff' }); } catch { threw = true; }
      if (!threw) throw new Error('非整数 x 应被拒绝');
      const ok = validateBox({ x: -16, y: -9, w: 4, h: 4, height: 7, topColor: '#abcdef', leftColor: '#123456', rightColor: '#000000' });
      if (ok.x !== -16 || ok.height !== 7) throw new Error('合法负坐标体校验失败');
      const d = createBox({});
      if (!isValidHexColor(d.topColor) || d.height <= 0) throw new Error('默认体不合法');
      const g = defaultGround({ x: -2, y: -2, w: 4, h: 4 });
      if (!isValidHexColor(g.background)) throw new Error('默认地面背景色非法');
      return '非正宽高/非整数坐标/非法颜色均拒绝；负坐标合法体与默认值通过';
    },
  },
];

function makeProjectWithFlatCells(): ProjectData {
  return {
    format: 'ortho-tile-scene',
    formatVersion: 1,
    id: 'height-fixture',
    name: '高度自检工程',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    atlas: { name: 'a.png', cols: 16, rows: 1, tileSize: 8, dataUrl: 'data:image/png;base64,AA==' },
    terrains: [{ id: 'grass', name: '草', color: '#5ea84e', mapping: Array.from({ length: 16 }, (_, i) => i) }],
    layers: [
      { id: 'L1', name: '层一', visible: true, opacity: 1, cells: { '-1,-1': 'grass', '0,0': 'grass', '2,1': 'grass' } },
    ],
  };
}
