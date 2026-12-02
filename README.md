# 正交瓦片场景编辑器 · Ortho Tile Scene Editor

用 **React 18 + TypeScript + Vite + Canvas 2D + IndexedDB** 实现的正交瓦片（tile）场景编辑器。
核心是题目要求的 **16 项邻接掩码自动接头**：沿草地画路时，转弯、十字、断头和接头会随四邻
自动换成正确贴片；擦掉一格后，相邻格不会再保留指向空格的路口。内置一套纯代码绘制的虚构地形
图集（4 种地形 × 16 个掩码变体），工程、图集、映射均可保存、重开、导入导出。

![主界面](docs/screenshots/01-editor.png)

- 同尺寸正方形贴片图集网格；**每种地形都有完整 16 项映射**（`mapping[mask] = 图集索引`）。
- 单元只保存**地形身份**；掩码与真实图集索引永远是渲染/检查时的派生值，不写进编辑来源。
- 坐标为**可负整数格**；鼠标经平移缩放逆变换后用 `Math.floor` 落格，负侧不会被截断到 0 格。
- **有序透明图层**：邻居只在同一图层、同一地形身份内计算，另一层的同类道路不算邻居。
- 工具：检查 / 地形笔 / 矩形填充 / 擦除 / 拾取 / 平移；笔划整条一次撤销，撤销恢复身份后重新求接头。
- 渲染二选一：**16×16 离屏分块缓存（脏块重建 + 指标）** 或 **逐格直绘（对照）**；
  实时显示贴片绘制量、块重建次数、缓存块数与保留/重建像素。
- PNG 按用户指定格矩形导出，导出后回读文件并与区域预览**逐格像素哈希核对**；隐藏图层不导出。
- **独立等角高度预览**（顶栏「平面 / 高度」切换，不调用角色碰撞）：选定地图矩形 + 背景色先合成
  不透明地面纹理，再叠加轴对齐长方体（整数格底面、正整数高度、三面不透明颜色）。世界点按
  `u=x-y`、`v=(x+y)/2-z` 投影，深度 `d=x+y+z`（大者近），像素裁决固定
  **(d → 稳定对象号 → 面号)**；提供「面光栅+深度缓冲」与「(1,1,1) 射线求交」两套实现，
  逐像素一致并各自上报深度像素量/覆盖写入或求交候选/内存，支持窗口基准测量、3D 拾取反算世界点、
  同位置标记、删除露出、二维隔离与同源 PNG 导出。
- JSON 保存地形身份、16 项映射与图集（dataURL 随工程）；IndexedDB 保存命名工程与自动保存；
  高度场景（底面/高度/相机/三面颜色身份）随工程一起保存恢复，旧文件缺省字段自动兼容。
- 内置「跨块验证工程」：跨 16 格分块边界的拐弯/十字、边界擦除点 `(0,16)`、水塘跨块、
  异质不相连的石板引道，以及一个默认隐藏的「跨层同类验证层」。

![应用内自检 15/15](docs/screenshots/02-selftest.png)

---

## 一、本地启动

环境要求：Node.js ≥ 20（本工程在 Node 22.14 验证）、npm ≥ 10。仓库已带 `.npmrc`
（registry 指向 `https://registry.npmmirror.com`）。

```bash
# 1. 安装依赖
npm install

# 2. 本地开发（热更新），访问 http://localhost:5173
npm run dev

# 3. 生产构建（先 tsc 严格类型检查，再 Vite 打包到 dist/）
npm run build

# 4. 本地预览构建产物，访问 http://localhost:8080
npm run preview
```

> 容器内所有服务均监听 `0.0.0.0`；端口可在 `vite.config.ts` 调整。

## 二、Docker 一键启动（交付物含 Dockerfile / Compose）

```bash
# 方式 A：Docker Compose（推荐）
docker compose up --build
# 打开 http://localhost:8080 （宿主机 8080 -> 容器 nginx 80）

# 方式 B：原生 docker
docker build -t ortho-tile-editor:1.0.0 .
docker run -d --name ortho-tile-editor -p 8080:80 ortho-tile-editor:1.0.0
# 打开 http://localhost:8080
```

镜像为多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`，产物由
`nginx:1.27-alpine` 托管（`nginx.conf` 含 gzip、哈希资源长缓存与 SPA 回退）。

## 三、测试账号

**本项目是纯前端单机应用，没有后端、没有登录与账号体系，因此不存在测试账号**——
启动后打开浏览器即可使用；首次进入自动载入内置「跨块验证工程」，并写入 IndexedDB 自动保存。

## 四、使用指南

| 操作 | 方式 |
| --- | --- |
| 选择工具 | 顶栏按钮或快捷键 `V` 检查 / `B` 地形笔 / `R` 矩形填充 / `E` 擦除 / `I` 拾取 / `H` 平移 |
| 绘制 / 擦除 | 左键拖拽；笔刷可选 1×1、3×3、5×5；一次拖拽 = 一条笔划 = 一条撤销记录 |
| 矩形批量 | 选「矩形填充/擦除」后左键拖出矩形，松手一次性提交整个格集合 |
| 平移视图 | 右键拖拽、中键拖拽、按住空格拖拽，或选「平移」工具 |
| 缩放 | 滚轮以光标为锚缩放（4–200 px/格）；顶栏 `+/−`、百分比、适应按钮（或按 `F`） |
| 检查格 | 选「检查」点击格子：右侧显示图层、地形身份、掩码位图、位权分解、真实图集索引（列/行） |
| 改映射 | 左侧「地形与 16 项映射」选地形 → 点 16 个掩码槽之一 → 点下方图集贴片（或直接填索引） |
| 换图集 | 「上传本地图集」需按网格填写列/行/单片像素并校验尺寸；也可一键恢复内置虚构图集 |
| 图层 | 增删、复制、双击改名、上下移动（数组顺序=自底向上渲染顺序）、眼睛显隐、不透明度滑块 |
| 撤销/重做 | `Ctrl/Cmd+Z`、`Ctrl+Shift+Z` 或 `Ctrl+Y`；顶栏按钮 |
| 保存 | 顶栏「保存」写入 IndexedDB（用当前工程名/输入名）；编辑后 0.9s 防抖自动保存 |
| 重开 | 刷新页面自动恢复自动保存；顶栏「工程」打开命名记录 / 新建 / 载入演示 / 删除 |
| JSON | 「导出JSON」下载 `.tileproj.json`；「导入JSON」选择文件即可恢复（含图集） |
| PNG | 「导出PNG」填写起点 X/Y 与宽高（格，可负）、倍率 1×/2×/4× → 导出并自动逐格核对 |
| 高度视图 | 顶栏「平面 / 高度」切换；高度画布拖拽平移、滚轮缩放、左键拾取（最前体/面+反算世界点） |
| 高度体 | 右侧 ＋ 新增、火花图标载入演示场景；列表选中后改整数底面/正高度与三面颜色、垃圾桶删除 |
| 高度地面 | 右侧「地面合成」改矩形与背景色；平面图层顺序仅用于此纹理合成，平面编辑后才重合成 |
| 高度策略 | 「面光栅+深度缓冲 / 射线求交」切换；「窗口基准测量」逐步增大窗口对比深度像素/写入/候选/内存 |
| 高度 PNG | 高度视图顶栏「高度PNG」用相同采样与遮挡导出，另一策略逐像素核对并回读 PNG |
| 自检 | 顶栏「自检」运行 22 组核心规则 + 4 项浏览器像素/存储检查，共 26 项 |

## 五、核心实现说明

### 1. 16 掩码接头（`src/core/masks.ts`）

位权严格按题目：**上方同类 = 1，右 = 2，下 = 4，左 = 8**，掩码和 `m ∈ 0..15`。
`atlasIndex = terrain.mapping[m]`，映射数组长度必须为 16、元素为图集行优先索引。
`computeMask(layer, x, y, terrainId)` 只查**同一个 `LayerData`** 的四个键，
键为 `` `${x},${y}` ``；该格为空或邻居地形身份不同都不置位。

内置图集 `src/atlas/defaultAtlas.ts` 为 16 列 × 4 行、单片 32px 的纯代码画布：
第 r 行是第 r 种地形（草地/泥土路/石板路/河水），行内第 m 格按掩码方向绘制连通臂、
外描边与确定性纹理；`mask=15` 铺满、`mask=0` 画孤立斑。默认映射
`mapping[m] = r*16 + m`，因此演示工程开箱即有正确的跨块拐弯/接头美术。

### 2. 负坐标与视图逆变换（`src/core/coords.ts`）

```
screenCss = worldCell * scale + offset
cell      = floor((screenCss - offset) / scale)   // Math.floor，向负无穷取整
```

`floorCell(-0.2) = -1`、`floorCell(-16.0001) = -17`；分块坐标同样用
`Math.floor(c / 16)`，所以 `(-1,-1)` 属于块 `(-1,-1)`，跨块边界语义一致。
滚轮缩放用 `zoomAt` 保持光标下的世界格不动。

### 3. 批量提交与撤销（`src/core/model.ts`、`history.ts`、`ops.ts`）

- 笔划段先用 Bresenham 连线 + 方形足迹在 `Map<key, terrainId|null>` 中**形成最终格集合**
  （同批去重、集合语义）；矩形同理。
- `SceneModel.commitBatch` 对整个集合做 diff 后统一写入，返回 `CellChange[]`
  （含 `before/after` 地形身份，`null` = 空格）。
- 一次指针拖拽的所有段变化由 `StrokeTransaction` 按格键合并（保留最早 before、最新 after），
  松手时压成**一条**历史；`Ctrl+Z` 整条回滚。
- 撤销/重做只调用 `applyChanges` 恢复地形身份，然后对「变化格 + 四邻」重新标记脏块；
  掩码与贴片在重建块时由当前模型/映射**重新派生**，从不恢复屏幕像素或旧接头索引。

### 4. 分块缓存渲染与指标（`src/render/ChunkRenderer.ts`、`src/core/chunkIndex.ts`）

- 块大小 `CHUNK_SIZE = 16` 格；每个图层一套离屏 canvas，原生分辨率 `16*atlas.tileSize`
  （与视图缩放无关）。主帧按图层顺序 `drawImage` 块画布并应用 `globalAlpha = opacity`。
- 格变化后 `affectedChunkKeys(layerId, changes)` 收集「变化格 + 四邻」所在块键
  （天然覆盖跨块：边界格的邻居在邻块），只重建脏块；重建时 `clearRect` 后按当前模型重算。
- 映射变更通过 `ChunkIndex.markTerrainDirty(terrainId)` **按块重建时记录的地形引用**精确失效；
  换图集/载工程则全量失效并清空块画布。
- 统计（`src/core/types.ts` 的 `RenderStats`，右侧面板 4Hz 刷新）：
  本帧/累计贴片绘制次数、本帧/累计块重建、本帧复用块数、缓存块数、
  本帧/累计保留像素（从缓存块 blit 的源像素）、累计重建像素、FPS、直绘可见格数。
- 「逐格直绘」模式每帧遍历可见格直接 `drawAtlasTile`，平移时贴片绘制量随可见格增长，
  可与分块模式的复用数据直接对比。两种模式共用同一套 `computeMask + drawAtlasTile`，
  接头正确性只有一套实现。

### 5. 持久化与导出（`src/core/storage.ts`、`serialize.ts`、`render/tileDraw.ts`）

- IndexedDB 库 `ortho-tile-scene-editor`，对象仓 `projects`（keyPath `id`）；
  命名工程用工程 id，自动保存固定记录 `__autosave__`（编辑防抖 900ms）。
  存储接口 `ProjectStorage` 另有 `MemoryStorage` 供 Node 测试与降级。
- 工程记录与 `.tileproj.json` 同构：`{ format, formatVersion, id, name, atlas{name,cols,rows,tileSize,dataUrl}, terrains[{id,name,color,mapping[16]}], layers[{id,name,visible,opacity,cells:{"x,y":terrainId}}] }`。
  **格数据中没有掩码/图集索引字段**；导入时严格校验 16 项映射、索引范围、格键整数坐标与地形引用。
- PNG 导出与对话框预览共用 `renderRegion`（按矩形遍历、跳过隐藏层、应用透明度）；
  导出后 `canvas.toBlob` → 下载 → 解码回 canvas → `compareCanvasesCellByCell`
  对每格 `tilePx×tilePx` 块做 FNV-1a 像素哈希逐格比对。

### 6. 等角高度预览（`src/core/height.ts`、`heightRender.ts`、`render/heightGround.ts`）

- **数据模型**：`HeightBoxData` 为轴对齐长方体——整数格底面 `[x,x+w)×[y,y+h)`（坐标可负）、
  正整数 `height`、顶面/左墙/右墙三面 `#rrggbb` 不透明色；`HeightSceneData` 含体数组、
  地面设置（矩形 + 背景色）与等角相机（缩放 + 平移）。`validateBox` 严格校验，
  序列化在 `serialize.ts` 中做往返与非法拒绝，旧工程无该字段时惰性创建。
- **投影与深度（题目固定公式）**：`u=x-y`、`v=(x+y)/2-z`，再乘 `scale` 加 `offset`；
  深度 `d=x+y+z`，越大越近。**裁决只有一个入口** `shouldReplace/pickWinner`：
  d 降序（共享棱用 ε 等值）→ 稳定对象号 `seq` → 面号 rank（顶 0、左墙 1、右墙 2）。
  `seq` 由体 id 的全局排序名次派生，**与数组位置无关**，因此逆序/乱序遍历画面不漂移。
- **两条实现路径，像素级一致**：
  - 面光栅：三个可见面三角化，重心坐标插值 d，做窗口大小深度缓冲；统计深度元素数、
    三角形片元候选与覆盖写入次数（重叠面会重复写）。
  - 射线求交：每像素中心发射平行于 `(1,1,1)` 的直线，对各体做 slab 求交取 d 最大者；
    不保留整张深度缓冲，先过屏幕包围盒（轻量空间索引）再求交，统计 slab 候选、剔除与命中数。
  - 两条路径共用同一地面最近邻采样与同一裁决，`benchmarkHeight` 在多个窗口尺寸下断言
    RGBA 与对象/面归属逐像素相同，并记录随窗口增长的工作/内存差异。
- **地面合成与失效纪律**：`HeightGroundCache` 复用平面 `renderRegion`，先铺不透明背景色、
  再按平面图层数组顺序叠地图，取每格代表色供最近邻采样。平面修订号 `flatRevision`
  在任意图层格/显隐/透明度/映射/图集变化时 +1 触发重合成；**高度体增删改不增加修订号、
  不回写 `layers.cells`**（自检逐字节断言）。
- **拾取与导出**：`pickHeight` 用与渲染完全相同的射线 + 裁决，返回最前对象、面身份与反算世界点；
  共享边同裁决不漏缝。高度 PNG 导出与画布共用 `renderHeight`（同像素中心、同遮挡），
  再用另一策略逐像素核对、PNG 编码后解码回读比对。
- **同位置标记**：平面选中格中心 `(x+0.5, y+0.5, z=0)` 经等角相机投影，在高度画布以绿十字标记。

### 7. 目录结构

```
src/
  core/            纯逻辑（无 DOM 依赖，可被 node:test 直接执行）
    types.ts       数据模型与统计类型（含可选 heightScene）
    coords.ts      整数格键、floor 落格、视图变换、分块坐标/脏键规划
    masks.ts       1/2/4/8 掩码、16 项映射校验与索引派生
    ops.ts         Bresenham 笔划、笔刷足迹、矩形最终格集合规划
    model.ts       SceneModel：批量提交、撤销重放、图层/地形操作、包围盒
    history.ts     历史栈与笔划事务（整条合并）
    chunkIndex.ts  块脏标记与地形引用追踪（DOM 无关账本）
    serialize.ts   ProjectData ↔ JSON 校验/序列化（含 heightScene）、文件下载
    storage.ts     IndexedDbStorage + MemoryStorage
    height.ts      等角高度模型：体/地面/相机、投影、深度、稳定 seq、面号、演示场景
    heightRender.ts  面光栅/射线双策略渲染、深度统计、拾取反算、窗口基准
    heightSelfTest.ts 10 组等角高度纯逻辑自检
    selftest.ts    核心规则自检（聚合平面 12 + 高度 10 场景）
    browserSelfTest.ts  浏览器附加检查（Canvas/块像素/IDB/高度真实渲染）
  atlas/defaultAtlas.ts  程序化虚构图集 + 跨块验证演示工程
  render/
    tileDraw.ts    贴片绘制、区域渲染、PNG 回读、逐格哈希核对
    ChunkRenderer.ts     离屏分块缓存渲染器 + 直绘模式 + 指标
    heightGround.ts     平面地图 → 不透明地面纹理缓存（修订号失效）
  editor/EditorStore.ts  中央仓库（订阅、指针手势、历史、持久化、平面/高度动作）
  components/      TopBar / CanvasStage / HeightCanvas / HeightPanel / HeightExportDialog /
                   LayerPanel / TerrainPanel / InspectorPanel / StatsPanel / ExportDialog /
                   ProjectsDialog / SelfTestDialog / HelpDialog / Modal / Icon / TileThumb
  App.tsx          布局、全局快捷键、启动初始化、平面/高度视图切换、模态与 Toast
test/core.test.ts  node:test 套件
```

---

## 六、验证方式与本次实际执行结果

以下结果均为本仓库在当前隔离容器内**实际执行**得到（运行时：Node v22.14.0、
Python 3.12、Debian 12；无头浏览器为 chrome-headless-shell 131.0.6778.33 + Playwright 1.49）。

### 1. 单元/规则测试（`npm test`）

命令：`npm test`（=`node --import tsx --test test/core.test.ts`）

结果：**tests 4 / pass 4 / fail 0**；其中聚合的 22 组核心场景全部 PASS（原 12 组平面场景 +
新增 10 组等角高度场景）。高度场景为：

```
PASS height-projection        投影 u=x-y/v=(x+y)/2-z、深度 d=x+y+z、(1,1,1) 射线反算
PASS height-dual-strategy     三个窗口下面光栅与射线 RGBA+对象+面逐像素一致
PASS height-shared-edge       紧贴体共享棱不漏缝；同深度按对象号再面号裁决；重复渲染零漂移
PASS height-order-invariant   逆序与两种乱序下颜色与稳定对象号归属均不变
PASS height-negative-pick     负坐标体可渲染；缩放后拾取命中最前体/面并反算世界点
PASS height-delete-reveal     删除前景体后原像素全部露出为后体/地面，无空洞
PASS height-flat-untouched    高度/底面增删改后二维 layers.cells 逐字节不变
PASS height-serialize         底面/高度/相机/三面颜色往返；旧文件兼容；非法数据被拒绝
PASS height-benchmark         深度元素随 W×H 增长；射线深度缓冲恒 0、候选随像素增长
PASS height-validation        非正宽高/非整数坐标/非法颜色拒绝；负坐标合法体通过
```

另保留原平面附加断言：`zoomAt` 光标锚点、80×80 矩形 6400 格提交后脏块 ≤36 且角点掩码为 6、
`floorCell(-16.0001)=-17` 等。

### 2. 类型检查与生产构建（`npm run build`）

`tsc -b`（strict + noUnusedLocals/Parameters）零错误；Vite 构建成功：

```
dist/index.html                   0.44 kB
dist/assets/index-*.css          20.84 kB │ gzip:  4.86 kB
dist/assets/index-*.js          283.44 kB │ gzip: 96.96 kB
✓ built
```

`npm run dev` 启动后 `http://127.0.0.1:5173/` 返回 200，`/src/main.tsx`、`/src/App.tsx`
经 Vite 转换返回 200；`npm run preview` 在 8080 返回 200 且引用最新哈希产物。
`docker-compose.yml` 已用 PyYAML 解析校验通过（服务 `tile-scene-editor`，端口 `8080:80`）。

> 说明：当前验证容器内没有 docker CLI / daemon，且执行用户非 root，因此**未实际构建/运行
> Docker 镜像**；Dockerfile 与 Compose 按标准多阶段/nginx 写法提供，在有 Docker 的环境执行
> `docker compose up --build` 即可一键启动。应用本身已通过下方真实浏览器端到端验证。

### 3. 真实浏览器端到端验证（Playwright + headless Chromium 131）

驱动脚本以 1440×900 打开 `http://127.0.0.1:8080/`（`npm run build` 后的生产产物，由
`vite preview` 托管），全程监听 `pageerror` 与 `console.error`。无头运行所需的系统库
（atk/gbm/drm/xkbcommon 等）在当前非 root 容器内通过 `apt-get download` + 解包到本地目录、
以 `LD_LIBRARY_PATH` 注入，未改动系统环境。

**等角高度预览专项 E2E：16/16 步骤通过，pageErrors=0、consoleErrors=0**

1. `app-boot` 应用就绪；切到高度视图 `heightMode=true`。
2. `demo-height-scene` 载入 10 个体（高矮交错/投影重叠/紧贴/同深度/负坐标），体覆盖像素 > 0。
3. `canvas-painted` 真实画布取到不透明像素（非空背景）。
4. `raycast-strategy` 切射线：`rayCandidateTests>0`、`depthEntries=0`（不保留整张深度缓冲）。
5. `raster-strategy` 切回光栅：`depthEntries=W×H`、`depthWrites>0`（保留窗口大小深度数据）。
6. `benchmark` 窗口基准测量 4 个尺寸全部双策略逐像素一致（✓）。
7. `pick-hud` / `pick-kind-valid` 画布中心点击，HUD 显示最前体、面身份（如「右墙 x=x+w」）
   与反算世界点 `(x,y,z)`、深度 d；非二维包围框先到先得。
8. `flat-terrain-untouched` 改体高度后，平面 `layers.cells` 序列化结果逐字节不变。
9. `add-remove-box` 新增 10→11、删除 11→10，删除后画面正常（后体/地面露出）。
10. `shared-position-marker` 平面选中格在高度视图出现同一位置绿十字标记。
11. `height-png-export` 导出 `iso-height_*.png`，另一策略逐像素核对 + PNG 回读全部通过。
12. `inapp-selftest` 应用内自检 **26/26 全通过**（核心规则 22 + 浏览器检查 4）。
13. `browser-height-selftest` 新增的 `browser-height`：真实 Canvas 双策略零差异、
    30000 像素全像素拾取一致、PNG 回读零差异。
14. `no-page-errors` 全程无未捕获异常、无 console error。

**刷新持久化专项 E2E：PERSIST_OK**——改体高度与顶面颜色 → 等待自动保存 → `page.reload()`，
体数量、底面几何、三面颜色、相机、地面矩形/背景全部一致恢复。

> 平面瓦片编辑（笔划/矩形/擦除/撤销/平面 PNG 导出/工程库）的既有 8 步 E2E 与截图 01–07
> 来自基线交付，本次未改动其代码路径；其规则仍由 22 组核心测试与应用内自检持续覆盖。

证据截图见 `docs/screenshots/`：

| 文件 | 内容 |
| --- | --- |
| `01-editor.png` | 主界面：演示工程渲染、图层、映射编辑器、统计指标 |
| `02-selftest.png` | 应用内自检（基线 15 项） |
| `03-after-paint.png` | 鼠标手绘 5 格笔划后 |
| `04-export-dialog.png` | 导出对话框与区域预览（负坐标矩形） |
| `05-export-verify.png` | PNG 导出后逐格核对 6912/6912 通过 |
| `06-projects.png` | IndexedDB 工程库与自动保存 |
| `07-reopened.png` | 刷新重开后恢复的同一工程 |
| `08-height-selftest.png` | 应用内自检 26/26（含等角高度 10 核心 + 浏览器高度检查） |
| `09-height-preview.png` | 等角高度预览：三面着色体遮挡、地面纹理、拾取 HUD、同位置标记、双策略指标 |
| `10-height-dpr2.png` | 设备像素比 2 下叠加层与像素缓冲对齐（绿十字不错位） |

### 4. 题目验收点 → 验证对照

| 题目要求 | 落地位置 | 已执行的验证 |
| --- | --- | --- |
| 沿路画路、转弯接头随邻格自动换贴片 | `masks.ts` + 内置 16 变体图集 + 演示网络 | 单测位权序列；浏览器截图可见跨块拐弯/十字；自检像素级 |
| 擦一格后旁边不留通往空处的路口 | 脏块规划含四邻 + 重建重算掩码 | `demo-boundary-erase`（掩码 10→8/2）；`browser-chunk-stale` 像素断言 |
| React/TS/Canvas/IndexedDB | 全栈前端工程 | `tsc` strict + build 通过；浏览器 E2E 全流程 |
| 本地图集 + 虚构地形，可保存/重开/导出小场景，图集随工程 | `defaultAtlas.ts`、`storage.ts`、`serialize.ts` | IDB 往返单测 + 浏览器 reload 恢复 + JSON 往返单测 |
| 同尺寸正方形网格、每地形完整 16 项映射 | `TerrainDef.mapping[16]` + 映射编辑器 | 12 场景断言长度/范围；面板 16 槽可编辑 |
| 身份存储；上1右2下4左8求和；空格/异类不连 | `computeMask` | `mask-bit-order`、`different-terrain-no-connect` |
| 可负整数坐标 + 有序透明图层；跨层不邻居 | `coords.ts`、`LayerData[]` | `negative-floor`、`cross-layer-isolation`、reload 截图 |
| 逆变换后 floor 落格（负侧不用截断） | `screenToCell/floorCell` | 专门断言 `-0.178→-1` 等 |
| 地形笔/矩形/擦除/拾取/笔划撤销 | `EditorStore` 手势 + `HistoryStack` | 真实鼠标笔划 + Ctrl+Z E2E；撤销重算单测 |
| 批量先成最终集合再更新格与四邻；撤销恢复身份重求接头 | `ops.ts`/`commitBatch`/`invalidateChanges` | `batch-final-set`、`stroke-undo-recompute` |
| 分块/直绘二选一 + 绘制量/块重建/保留像素 | `ChunkRenderer` + `StatsPanel` | 主界面指标截图（首帧 256 块重建、稳态帧 0 重建、保留像素累计） |
| 跨块拐弯、边界擦除、反复平移同一工程 | `createDemoProject` | 演示工程含全部要素；E2E 截图与自检 |
| 图层顺序/显隐/透明决定画面；选格看地形/掩码/真实索引 | `LayerPanel`/`InspectorPanel` | 面板与检查器截图；`inspectSelected` 派生 |
| PNG 按指定矩形导出并与预览逐格核对；隐藏层不导出 | `ExportDialog` + `tileDraw` | 6912/6912 哈希一致 E2E；隐藏层差异自检 |
| JSON 保地形和图集引用，不冒充接头索引 | `serialize.ts` | `json-roundtrip` 断言无 `mask/atlasIndex` 字段 |
| 独立等角高度预览，不调用角色碰撞；矩形+背景色先合成不透明地面 | `height.ts`/`heightGround.ts`/`HeightCanvas` | 高度 E2E 真实渲染；`height-flat-untouched` 证明二维隔离 |
| 整数格底面、正整数高度、各面不透明颜色；坐标可为负 | `validateBox` + `HeightPanel` | `height-validation`、`height-negative-pick` |
| 投影 u=x-y、v=(x+y)/2-z；深度 d=x+y+z 大者近 | `projectWorld/depthOf/pixelRay` | `height-projection` |
| 像素按 (d, 稳定对象号, 面号) 裁决，不按脚点/中心排序；共享边不漏缝 | `pickWinner` + 稳定 `seq` | `height-shared-edge`、`height-order-invariant`（逆序/乱序零漂移） |
| 面光栅与 (1,1,1) 射线两实现，逐像素一致 | `heightRender.ts` 双 Renderer | `height-dual-strategy`、`browser-height` 真实 Canvas 零差异 |
| 增大窗口记录深度像素量/覆盖写入或求交候选/内存，而非只给帧率 | `benchmarkHeight` + `HeightPanel` 基准表 | `height-benchmark` + E2E `benchmark` 4 尺寸全 ✓ |
| 点击选到最前对象/面并显示反算世界点，非包围框先到先得 | `pickHeight` + 拾取 HUD | `height-negative-pick`、E2E `pick-hud` |
| 删除前景立即露出后体与地面；改高度不覆盖二维地形 | `removeHeightBox`/修订号失效 | `height-delete-reveal`、`height-flat-untouched` |
| 平面与高度视图保留同一位置标记 | `flatMarkerScreen` + 绿十字 | E2E `shared-position-marker` |
| 高度 PNG 用相同像素采样与遮挡规则；保存恢复底面/高度/相机/面身份 | `HeightExportDialog` + `serialize` | E2E `height-png-export`、`height-serialize`、刷新 PERSIST_OK |
| 验证负坐标/跨层/换映射/整笔划撤销/关闭重开/旧块不盖新接头 | `selftest.ts` + `browserSelfTest.ts` | 全部在 `npm test` 与应用自检/E2E 中实际执行通过 |

## 七、数据与隐私

- 所有数据仅保存在浏览器本地 IndexedDB（库名 `ortho-tile-scene-editor`）与你主动导出的
  JSON/PNG 文件中；应用不发起任何网络请求（依赖仅在构建期安装）。
- 内置图集由代码生成；上传的图集以 dataURL 嵌入工程记录与 JSON，因此工程文件自包含。
- 清除浏览器站点数据会删除 IndexedDB 工程；请用「导出JSON」做长期备份。

## 八、开发备注

- 核心逻辑（`src/core`）不依赖 DOM/React，`npm test` 直接用 tsx 执行；
  应用内「自检」面板复用同一套 `runCoreSelfTests()`，并追加浏览器像素/存储检查。
- 若在无桌面库的精简 Linux 容器中运行无头浏览器，需要 Chromium 依赖库
  （libatk、libgbm、libdrm、libxkbcommon、libXi 等）；本仓库的 Docker 镜像基于
  node/nginx，不包含浏览器，浏览器验证仅在开发容器中按需进行。
