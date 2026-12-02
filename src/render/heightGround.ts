// 等角地面纹理缓存：把平面地图按“图层数组顺序”合成为不透明地面，
// 再逐格取代表色供等角渲染最近邻采样。
//
// 失效纪律：只有平面地形/映射/图集/图层显隐透明度或地面矩形/背景色变化时才重建；
// 高度体自身的增删改不触发重建（高度预览过期 ≠ 地面重合成），
// 更不会回写任何二维地形数据。

import type { AtlasSource } from './tileDraw';
import { renderRegion } from './tileDraw';
import { createMapGroundSampler } from '../core/heightRender';
import type { GroundSampler, HeightSceneData, Rgba } from '../core/height';
import type { ProjectData } from '../core/types';

export class HeightGroundCache {
  private key = '';
  private sampler: GroundSampler | null = null;

  /** 平面编辑后调用：下次取用时重新合成。 */
  invalidate(): void {
    this.key = '';
  }

  /** 取当前地面采样器；平面修订号或地面设置未变化时复用上次合成结果。 */
  get(scene: HeightSceneData, project: ProjectData, atlas: AtlasSource, flatRevision: number): GroundSampler {
    const rect = scene.ground.rect;
    // 修订号汇总所有平面编辑（格/显隐/透明度/映射/图集/图层结构），
    // 再叠加地面矩形与背景色，保证内容变化一定重合成，而不是只数格数。
    const key = [
      flatRevision,
      rect.x, rect.y, rect.w, rect.h,
      scene.ground.background,
      atlas.info.name, atlas.info.cols, atlas.info.rows, atlas.info.tileSize,
    ].join('#');
    if (this.sampler && this.key === key) return this.sampler;

    const canvas = document.createElement('canvas');
    const result = renderRegion(canvas, project, atlas, rect, 1, true);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('地面合成画布 2D 上下文不可用');
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const tilePx = result.tilePx;
    const cellColors = new Map<string, Rgba>();
    for (let cy = 0; cy < rect.h; cy++) {
      for (let cx = 0; cx < rect.w; cx++) {
        // 取格中心像素作为该格不透明代表色；完全透明格留给背景色。
        const px = Math.min(canvas.width - 1, cx * tilePx + Math.floor(tilePx / 2));
        const py = Math.min(canvas.height - 1, cy * tilePx + Math.floor(tilePx / 2));
        const i = (py * img.width + px) * 4;
        if (img.data[i + 3] > 0) {
          cellColors.set(`${rect.x + cx},${rect.y + cy}`, {
            r: img.data[i],
            g: img.data[i + 1],
            b: img.data[i + 2],
            a: 255,
          });
        }
      }
    }
    const sampler = createMapGroundSampler(rect, tilePx, cellColors, scene.ground.background);
    this.sampler = sampler;
    this.key = key;
    return sampler;
  }
}
