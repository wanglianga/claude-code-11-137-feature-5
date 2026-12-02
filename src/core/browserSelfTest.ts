// 浏览器环境附加自检：真实 Canvas 导出逐格核对、真实分块缓存的
// “边界擦除后旧块不得盖回新接头”像素级验证、IndexedDB 往返。
// 与 selftest.ts 的纯逻辑场景互补；由应用内“自检”面板调用。

import type { SelfTestResult } from './selftest';
import type { EditorStore } from '../editor/EditorStore';
import { createDefaultAtlas, createDemoProject } from '../atlas/defaultAtlas';
import { SceneModel } from './model';
import { ChunkRenderer } from '../render/ChunkRenderer';
import { createEmptyStats } from './types';
import { affectedChunkKeys } from './coords';
import { renderRegion, compareCanvasesCellByCell, canvasToPngBlob, blobToCanvas } from '../render/tileDraw';
import { IndexedDbStorage } from './storage';
import { renderHeight, pickHeight } from './heightRender';
import { createDemoHeightBoxes, demoHeightGround, toRuntimeBoxes } from './height';

function result(id: string, name: string, ok: boolean, detail: string): SelfTestResult {
  return { id, name, ok, detail };
}

/** 真实渲染路径：同一区域两次渲染逐格一致；隐藏层在导出渲染中被排除。 */
async function checkExportAndHidden(): Promise<SelfTestResult> {
  try {
    const bundle = createDefaultAtlas();
    const demo = createDemoProject(bundle);
    const atlas = { image: bundle.canvas as CanvasImageSource, info: bundle.info };

    // 1) 同源渲染确定性 + 逐格核对。
    const rect = { x: -4, y: -4, w: 12, h: 12 };
    const c1 = document.createElement('canvas');
    const r1 = renderRegion(c1, demo, atlas, rect, 1, true);
    const c2 = document.createElement('canvas');
    renderRegion(c2, demo, atlas, rect, 1, true);
    const cmp = compareCanvasesCellByCell(c1, c2, rect, r1.tilePx);
    if (!cmp.identical) throw new Error(`两次渲染有 ${cmp.mismatches.length} 格不一致`);

    // 2) 隐藏层排除：矩形覆盖默认隐藏的跨层验证层三格 (16,0)(17,0)(16,-1)。
    const hr = { x: 15, y: -2, w: 5, h: 5 };
    const vis = document.createElement('canvas');
    renderRegion(vis, demo, atlas, hr, 1, true);
    const all = document.createElement('canvas');
    renderRegion(all, demo, atlas, hr, 1, false);
    const cmpHidden = compareCanvasesCellByCell(vis, all, hr, 32);
    if (cmpHidden.identical) throw new Error('包含隐藏层与排除隐藏层的渲染应当不同');

    // 3) 当前工程（用户可能正在编辑）也做一次导出核对冒烟。
    const store = editorStoreRef;
    if (store?.model && store.atlas) {
      const b = store.model.contentBounds();
      if (b) {
        const rr = { x: b.minX, y: b.minY, w: Math.min(64, b.maxX - b.minX + 1), h: Math.min(48, b.maxY - b.minY + 1) };
        const a = document.createElement('canvas');
        const ra = renderRegion(a, store.model.data, store.atlas, rr, 1, true);
        const b2 = document.createElement('canvas');
        renderRegion(b2, store.model.data, store.atlas, rr, 1, true);
        const c = compareCanvasesCellByCell(a, b2, rr, ra.tilePx);
        if (!c.identical) throw new Error(`当前工程导出核对 ${c.mismatches.length} 格不一致`);
      }
    }
    return result(
      'browser-export',
      'Canvas 导出逐格核对 + 隐藏层不导出',
      true,
      `区域 ${rect.w}×${rect.h} 逐格一致；隐藏层开关产生 ${cmpHidden.mismatches.length} 个差异格`,
    );
  } catch (e) {
    return result('browser-export', 'Canvas 导出逐格核对 + 隐藏层不导出', false, (e as Error).message);
  }
}

/**
 * 像素级块缓存陈旧性验证：
 * 在独立演示工程上用真实 ChunkRenderer 渲染 -> 擦除跨块边界格 (0,16) ->
 * 标记脏块并重渲染 -> 断言被擦格块像素变透明、跨块邻块按新掩码重建。
 */
async function checkChunkStale(): Promise<SelfTestResult> {
  try {
    const bundle = createDefaultAtlas();
    const demo = createDemoProject(bundle);
    const model = new SceneModel(demo);
    const stats = createEmptyStats('chunks');
    const renderer = new ChunkRenderer(stats);
    const host = document.createElement('canvas');
    host.width = 420;
    host.height = 420;
    const hctx = host.getContext('2d', { willReadFrequently: true });
    if (!hctx) throw new Error('宿主 canvas 上下文不可用');
    const atlas = { image: bundle.canvas as CanvasImageSource, info: bundle.info };
    // 视图 A 让 (0,16) tile 位于屏幕 y≈40，覆盖块 @0,0 与 @0,1。
    const viewSelf = { scale: 32, offsetX: 0, offsetY: 40 - 16 * 32 };
    // 视图 B 平移到左侧，覆盖跨块邻块 @-1,0 与 @-1,1（含左邻格 (-1,16)）。
    const viewLeft = { scale: 32, offsetX: 16 * 32, offsetY: 40 - 16 * 32 };

    const keySelf = 'layer-road-main@0,1';
    const keyLeft = 'layer-road-main@-1,1';

    // 擦除前：两帧分别建立自身块与跨块邻块的基线像素。
    renderer.renderFrame(hctx, 420, 420, demo, atlas, viewSelf, 'chunks');
    renderer.renderFrame(hctx, 420, 420, demo, atlas, viewLeft, 'chunks');
    const selfChunk = renderer.getChunkCanvas(keySelf);
    const leftChunk = renderer.getChunkCanvas(keyLeft);
    if (!selfChunk || !leftChunk) throw new Error('首帧未建立预期块');

    // 被擦格 (0,16) 是块 @0,1 的本地 (0,0)，取 tile 中心像素。
    const selfCenterBefore = selfChunk.getContext('2d')!.getImageData(16, 16, 1, 1).data;
    if (selfCenterBefore[3] === 0) throw new Error('擦除前 (0,16) 块中心应不透明');
    // 左邻格 (-1,16) 是块 @-1,1 的本地 (15,0)；取其 tile 右缘中点 (块坐标 510,16)，
    // 掩码 10（左右连）时此处为土路；擦除后掩码变 8（只左连），右缘应为透明。
    const leftEdgeCtx = leftChunk.getContext('2d')!;
    const leftRightEdgeBefore = leftEdgeCtx.getImageData(510, 16, 1, 1).data;
    if (leftRightEdgeBefore[3] === 0) throw new Error('擦除前左邻 tile 右缘应有路面像素');
    const rebuildsBefore = stats.chunkRebuildsTotal;

    // 执行边界擦除 + 与编辑器相同的脏标记路径。
    const changes = model.commitBatch('layer-road-main', new Map([['0,16', null]]));
    renderer.markDirty(affectedChunkKeys('layer-road-main', changes.map((c) => ({ x: c.x, y: c.y }))));

    // 视图 A 重渲染：@0,1 在视野内必须重建，擦除格变透明。
    renderer.renderFrame(hctx, 420, 420, demo, atlas, viewSelf, 'chunks');
    const selfAfter = renderer.getChunkCanvas(keySelf)!
      .getContext('2d')!
      .getImageData(16, 16, 1, 1).data;
    if (selfAfter[3] !== 0) {
      throw new Error(`擦除后旧块仍在 (0,16) 绘制像素 alpha=${selfAfter[3]}（旧块盖回新接头）`);
    }

    // 视图 B 重渲染：跨块邻块 @-1,1 可见且已脏，必须按新掩码重建。
    renderer.renderFrame(hctx, 420, 420, demo, atlas, viewLeft, 'chunks');
    const leftAfter = renderer.getChunkCanvas(keyLeft)!
      .getContext('2d')!
      .getImageData(510, 16, 1, 1).data;
    if (leftAfter[3] !== 0) {
      throw new Error(`跨块邻块未按新掩码重建：(-1,16) 右缘 alpha=${leftAfter[3]}（仍指向被擦空格）`);
    }
    if (stats.chunkRebuildsTotal <= rebuildsBefore) throw new Error('脏块重建计数未增长');

    return result(
      'browser-chunk-stale',
      '分块缓存：边界擦除后旧块不盖回新接头（像素级）',
      true,
      `自身块中心 alpha 255→0；跨块左邻右缘 alpha 255→0；擦除后新增重建 ${stats.chunkRebuildsTotal - rebuildsBefore} 块次（累计 ${stats.chunkRebuildsTotal}）`,
    );
  } catch (e) {
    return result('browser-chunk-stale', '分块缓存：边界擦除后旧块不盖回新接头（像素级）', false, (e as Error).message);
  }
}

/** IndexedDB 真实往返（独立自检库，结束后删除）。 */
async function checkIdb(): Promise<SelfTestResult> {
  try {
    if (typeof indexedDB === 'undefined') {
      return result('browser-idb', 'IndexedDB 保存/重开', true, '当前环境无 IndexedDB，已由 MemoryStorage 测试覆盖');
    }
    const store = editorStoreRef;
    if (!store) return result('browser-idb', 'IndexedDB 保存/重开', false, '仓库未就绪');
    const db = new IndexedDbStorage('ortho-tile-editor-selftest');
    const data = store.model.data;
    await db.save({ id: 'selftest-record', name: '自检记录', savedAt: new Date().toISOString(), data });
    const rec = await db.load('selftest-record');
    if (!rec) throw new Error('读取返回空');
    if (JSON.stringify(rec.data.layers) !== JSON.stringify(data.layers)) throw new Error('图层格数据往返不一致');
    if (rec.data.atlas.dataUrl !== data.atlas.dataUrl) throw new Error('图集 dataUrl 未随记录保存');
    await db.close();
    await db.deleteDatabase();
    return result('browser-idb', 'IndexedDB 工程记录（含图集）保存/重开/删除库', true, `记录 ${data.layers.length} 图层、${Object.keys(data.layers[0]?.cells ?? {}).length}+ 格与图集 dataURL 完整往返`);
  } catch (e) {
    return result('browser-idb', 'IndexedDB 工程记录（含图集）保存/重开/删除库', false, (e as Error).message);
  }
}

// 由 SelfTestDialog 在调用前注入单例（避免 core -> editor 的运行时循环依赖）。
let editorStoreRef: EditorStore | null = null;
export function bindBrowserSelfTestStore(store: EditorStore): void {
  editorStoreRef = store;
}

/**
 * 真实 Canvas 等角高度检查：
 *  用真实地面合成（HeightGroundCache 走 renderRegion）渲染两策略，逐像素断言一致；
 *  把结果 putImageData 到真实画布 → PNG → 解码回读，逐通道比对；
 *  全像素拾取必须与归属缓冲一致（画面最前对象/面，非二维包围框先到先得）。
 */
async function checkHeightRender(): Promise<SelfTestResult> {
  try {
    const { HeightGroundCache } = await import('../render/heightGround');
    const bundle = createDefaultAtlas();
    const project = createDemoProject(bundle);
    const atlas = { image: bundle.canvas as CanvasImageSource, info: bundle.info };
    const scene = (() => {
      const ground = demoHeightGround();
      const s = {
        boxes: createDemoHeightBoxes(),
        ground,
        camera: { scale: 16, offsetU: 200, offsetV: 160 },
      };
      return s;
    })();
    const sampler = new HeightGroundCache().get(scene, project, atlas, 0);

    const W = 200;
    const H = 150;
    const raster = renderHeight(scene, sampler, W, H, 'raster');
    const ray = renderHeight(scene, sampler, W, H, 'raycast');
    let ownerMm = 0;
    let rgbaMm = 0;
    for (let i = 0; i < raster.owner.length; i++) {
      if (raster.owner[i] !== ray.owner[i] || raster.face[i] !== ray.face[i]) ownerMm++;
    }
    for (let i = 0; i < raster.rgba.length; i++) if (raster.rgba[i] !== ray.rgba[i]) rgbaMm++;
    if (ownerMm !== 0 || rgbaMm !== 0) {
      throw new Error(`双策略真实渲染不一致：归属 ${ownerMm}、RGBA ${rgbaMm}`);
    }

    // 全像素拾取与归属缓冲一致。
    let pickBad = 0;
    for (let py = 0; py < H; py++) {
      for (let px = 0; px < W; px++) {
        const idx = py * W + px;
        const p = pickHeight(scene, sampler, px + 0.5, py + 0.5);
        const o = raster.owner[idx];
        if (o >= 0 && (p.kind !== 'box' || p.seq !== o)) pickBad++;
      }
    }
    if (pickBad !== 0) throw new Error(`拾取与归属缓冲有 ${pickBad} 像素不一致`);

    // 真实画布 PNG 导出回读。
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    ctx.putImageData(new ImageData(raster.rgba, W, H), 0, 0);
    const blob = await canvasToPngBlob(canvas);
    const back = await blobToCanvas(blob);
    const backImg = back.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H);
    let pngMm = 0;
    for (let i = 0; i < raster.rgba.length; i++) if (raster.rgba[i] !== backImg.data[i]) pngMm++;
    if (pngMm !== 0) throw new Error(`高度 PNG 回读差异 ${pngMm} 通道`);

    // 体身份可由稳定序号反查。
    const runtime = toRuntimeBoxes(scene.boxes);
    const seqSet = new Set(runtime.map((b) => b.seq));
    if (seqSet.size !== scene.boxes.length) throw new Error('稳定对象号存在重复');

    return result(
      'browser-height',
      '等角高度：双策略真实 Canvas 一致 + PNG 回读 + 全像素拾取',
      true,
      `${W}×${H} 下光栅/射线归属与 RGBA 零差异；${W * H} 像素拾取全一致；PNG ${blob.size}B 回读零差异；体覆盖 ${raster.stats.boxCoveredPixels} 像素`,
    );
  } catch (e) {
    return result('browser-height', '等角高度：双策略真实 Canvas 一致 + PNG 回读 + 全像素拾取', false, (e as Error).message);
  }
}

export async function runBrowserSelfChecks(): Promise<SelfTestResult[]> {
  return [await checkExportAndHidden(), await checkChunkStale(), await checkIdb(), await checkHeightRender()];
}
