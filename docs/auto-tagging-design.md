# 自动技术栈标签：设计与接入方案

- 状态：已实施（P0–P4），`pnpm verify` 与 e2e 通过
- 日期：2026-12-04
- 上游调研：`<workspace>/261204_213353-html-stack-tagger`（大模型单文件 HTML 技术栈地图与打标规则）

本文记录自动技术栈标签在 Curio Box 中的数据模型、交互、检索与写入路径。结论优先，细节随后；实现时以此为准。

---

## 一、结论

1. 自动标签是**独立于手动标签的派生层**：存 `autoTags`，不写进 `meta.tags`，不写进 HTML 符印，不加 `auto:` 前缀。
2. 标签词汇复用 `形态:` 命名空间（如 `形态:threejs`、`形态:tailwind`、`形态:katex`），不新增命名空间。
3. 版本不进标签，保存在 `AutoTagRecord.version`，只用于展示与排查。
4. 导入时默认勾选高/中置信度建议；批量回填必须先预览再应用。
5. 移除即忽略：以 `ruleId` 写入 `dismissed`，下次重扫不复活；另有“恢复自动识别”清空忽略。
6. 检索默认合并手动与自动标签，并用 `auto:` / `manual:` 查询限定符切片；智能画册默认不纳入自动标签（老画册行为不变，新建画册显式开启）。

---

## 二、现状与约束

| 层 | 现状 | 约束 |
| --- | --- | --- |
| 数据模型 | `ArtifactBundleMeta.tags: string[]`（`src/types/index.ts`） | 需要新增来源/派生字段 |
| 持久化 | `meta.json` + 根 HTML 顶部 `<!--@curio {...}-->` 符印（`src/core/engine/meta-seal.ts`） | 符印是可携带格式，自动标签默认不入符印 |
| 导入 | 拖拽 → Composer 预填 → `createArtifact` | 导入是唯一的“推荐”入口；不要绕过确认 |
| 自愈导入 | 扫描到孤立 HTML 时读符印标签，否则回落默认标签 | 此处不得静默打标 |
| 检索 | `TagQueryEngine.match` 支持 AND/NOT/Glob/OR/rating/rev/has | 自动标签必须可整体排除或单独切片 |
| 标签编辑 | Inspector 直接增删 `meta.tags`，经 `updateArtifactMeta` 重写符印 | 自动标签写入不得复用该路径 |
| 未分类判定 | 只有 `形态:*` + `状态:新建` 仍算未分类 | 自动标签必须落在 `形态:` 下 |
| 智能画册 | 保存原始查询串，新工件自动入册 | 回填自动标签会改变既有画册成员 |

调研引擎的已知边界：静态解析、不执行页面；`p5` 的 `setup/draw`、`svg`（图标）、`fetch-api` 等特征存在误报；版本只在 URL 命中时可靠。

---

## 三、数据模型

```ts
export type TagConfidence = 'low' | 'medium' | 'high';

export interface AutoTagRecord {
  tag: string;              // 规范化标签，如 "形态:threejs"
  ruleId: string;           // 规则 id，如 "three"，用于忽略与重扫
  label: string;            // 展示名，如 "three.js"
  category: string;         // 规则分类，如 "3D"
  score: number;
  confidence: TagConfidence;
  version?: string;         // 如 "r128"，不进标签
  evidence: string[];       // ["url: ...", "code: ..."]
}

export interface AutoTagState {
  generatedAt: string;
  ruleSetVersion: number;
  contentHash: string;      // 剥符印后的源码指纹
  records: AutoTagRecord[];
  dismissed: string[];      // 被用户忽略的 ruleId
}

export interface ArtifactBundleMeta {
  schemaVersion: 3;
  tags: string[];           // 仅手动，语义不变
  autoTags?: AutoTagState;  // 派生，可整段删除重建
  // ...
}
```

派生视图统一由 `src/core/engine/tag-provenance.ts` 提供：

- `getEffectiveTags(meta)`：手动 ∪ 自动，按小写去重，手动优先。
- `getTagSource(meta, tag)`：`'manual' | 'auto' | undefined`。
- `mergeAutoTags(meta, hits, ruleSetVersion, contentHash)`：跳过手动已有标签、跳过 `dismissed`、按标签去重。
- `dismissAutoTag` / `clearAutoTags` / `restoreAutoTags` / `promoteAutoTag`。

### 迁移

- 旧 bundle 缺 `autoTags` 时按空状态读取。
- 新建与写入统一 `schemaVersion: 3`，用字面量类型强制所有构造点更新。
- 只读路径不升级版本；只有写入自动标签或标签变更时落新版本。

### 方案对比

| 方案 | 读路径改动 | 语义 | 问题 |
| --- | --- | --- | --- |
| A 独立 `autoTags`（采用） | 8~10 处改用派生视图 | 干净 | 改动面稍大 |
| B 同数组 + `tagOrigins` | 几乎不动 | 混杂 | 手动删除会被重扫复活，符印被污染 |
| C 标签串加前缀 | 不动 | 混杂 | `parseTag` 按冒号切分，DSL/Glob/去重全部变味 |

---

## 四、标签词汇

| 规则 id | 标签 | 说明 |
| --- | --- | --- |
| `three` | `形态:threejs` | r128 / importmap 都归入 |
| `tone` | `形态:tone` | |
| `tailwind` | `形态:tailwind` | |
| `katex` / `mathjax` / `mathjs` | `形态:katex` 等 | |
| `react` / `vue` / `svelte` | `形态:react` 等 | |
| `canvas2d` | `形态:canvas` | 与内置词对齐 |
| `webgl` / `webgpu` / `webaudio` | `形态:webgl` 等 | |
| `shader` | `形态:glsl` | |
| `svg` / `fetch-api` / `web-worker` 等 | 不 emit | 只保留证据，避免噪声 |

约束：

- 规则到标签的映射、是否 emit、最低置信度由 `stack-rules.ts` 的策展表决定，规则数据文件保持原样。
- 只有 `emit !== false` 的规则进入标签候选。
- 默认只落盘 `high` + `medium`；对高精度原生特征（`canvas2d`、`webgl`、`webaudio`、`shader`）允许下探到 `low`。
- 单件自动标签上限 8 条，按置信度、分数、分类排序截断。

---

## 五、交互

### 5.1 导入推荐

- 落点：`ArtifactComposerModal`。源码变化后 400ms 防抖运行 `analyseHtml`。
- 展示：元属性表单下方一条“自动识别”建议区，chip 可勾选；默认勾选 `defaultSelected`（高/中置信度）；`low` 显示为未勾选。
- 保存：`onSave` 负载增加 `autoTags: AutoTagState`；`tags` 输入框仍只承载手动标签。
- 设置项 `autoTagOnImport` 关闭时，不显示建议、不生成自动标签。

### 5.2 单件与批量

- 单件：Inspector 标签卡片“识别技术栈” → 建议列表 → 应用选中；“重新识别”用于过期内容。
- 批量：Gallery 工具栏“自动识别” → 扫描全部工件（顺序读取、进度条）→ 审查表（工件、手动标签、拟新增标签、置信度、是否过期）→ 默认勾选高置信度行 → 应用。
- 写入串行或小并发；应用前比对 `updatedAt`/`contentHash`，扫描后被改动则跳过。
- 应用后 toast 提供“撤销”（保留上一份状态于内存）。

### 5.3 移除

| 操作 | 行为 |
| --- | --- |
| 自动 chip `×` | 删除记录 + `dismissed` 追加 `ruleId` |
| 手动 chip `×` 且同标签有自动记录 | 同时删除自动记录并忽略 |
| 全部清除 | 清空记录 + 当前所有 `ruleId` 进入 `dismissed` |
| 恢复自动识别 | 清空 `dismissed` 并重扫 |
| 转为手动 | 写入 `tags`、删除自动记录、清除忽略 |

### 5.4 视觉

- 自动 chip：虚线边框 + 小 `A` 徽标 + 较低对比度 + tooltip（置信度/版本/证据）。
- Inspector 分区：“手动标签 (N)”与“自动识别 (M) · 规则 v1”。
- 卡片：手动标签优先，自动标签弱化排后，总数仍为 3，其余 `+N`。
- 不使用标签串前缀；可访问性依赖虚线 + 徽标 + 分区三重冗余，不只靠颜色。

---

## 六、检索

存储侧标签保持干净，查询侧加限定符：

```text
形态:webgl                # 手动或自动
auto:形态:webgl           # 只看自动
manual:形态:webgl         # 只看手动
-auto:*                   # 排除带自动标签的工件
```

- `TagQueryEngine.match` 在拆 token 时先剥 `auto:`/`manual:`（含中文别名 `自动:`/`手动:`），把来源过滤传入单标签匹配。
- `TagContext` 增加 `manualTags` / `autoTags` 两个池；未限定来源时仍用合并后的有效标签。
- 自动标签进入检索补全，但在候选中标注“自动”；输入 `auto:` / `manual:` 时只补全对应来源。打标输入框不启用限定符。

### 智能画册

- `SmartAlbumMeta` 增加 `includeAutoTags?: boolean`。
- 读取语义：`undefined` 视为 `false`（兼容老画册）；新建画册显式写 `true`；编辑器可切换。
- 全局设置 `autoTagsInSearch` 只影响画廊主搜索，不影响画册的自有开关。

---

## 七、写入路径与一致性

- 新增 `ArtifactRepository.updateAutoTags(filename, state)`：只写 `meta.json` 并刷新 IndexedDB 投影，不重写根 HTML 符印，不产生修订。
- `createArtifact` 增加可选 `autoTags` 参数；Composer 保存时传入。
- `updateArtifactMeta` 仍负责手动标签；调用方在标签变更时同步计算新的 `autoTags`（提升/忽略），一次写入。
- `saveMeta` 写投影时继承旧记录的 `htmlLastModified`，避免 reconcile 抖动。
- 导出 ZIP 包含 `.gallery/`，自动标签随 `meta.json` 迁移；复制单个 HTML 不含自动标签，重新导入时由推荐重新生成。
- 标签变更不进入版本历史，维持现状。

---

## 八、规则引擎落地

- `src/core/engine/stack-rules.json`：从调研的 `stack_rules.yaml` 机械转换的规则数据（仅匹配字段）。
- `src/core/engine/stack-rules.ts`：类型、`RULE_SET_VERSION`、规则 id → 标签/emit/最低置信度的策展表。
- `src/core/engine/stack-tagger.ts`：纯函数，预编译正则，逐条对齐 Python 版的注释剥离、依赖收集、计分、置信度与版本提取。
- 输出 `StackTagHit[]` + `cdn`/`delivery`/`deps`；`defaultSelected` 由策展策略计算。
- 测试：移植调研的 6 个 fixture / 9 条断言，并补充 emit 过滤、置信度门槛、版本抽取、注释误报、`auto:` 相关不回归。
- 性能：68 条规则对 ~100KB 文本为毫秒级；Composer 防抖；超大文件后续可移入 Worker。
- 规则静态可信；若未来支持运行时编辑，必须放 Worker 并设超时，防 ReDoS。

---

## 九、风险

| 风险 | 缓解 |
| --- | --- |
| 智能画册成员静默变化 | `includeAutoTags` 默认关 + 新建显式开 |
| 误报损伤信任 | 只 emit 策展规则；低置信度默认不落盘（高精度原生特征除外）；证据可查；一键清除 |
| 标签膨胀 | 分区、卡片折叠、置信度门槛、单件上限 |
| 重扫复活 | `dismissed` 以 `ruleId` 为准 |
| 规则漂移 | 单一规则数据源 + `RULE_SET_VERSION` + 过期标记 |
| 批量覆盖编辑 | 应用前复核 `updatedAt` 与 `contentHash`，扫描后被改动的工件自动跳过 |
| schema 演进 | 字面量 3 + 归一化读 |

---

## 十、分期与验收

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P0 | 规则数据、引擎、测试 | 引擎输出与调研脚本在 fixture 上一致；`pnpm test` 通过 |
| P1 | 数据模型、仓储、Inspector、视觉分区 | 单件可识别/应用/忽略/恢复/提升；手动标签行为不变 |
| P2 | Composer 导入推荐 | 导入时可选择建议；保存后进入自动层；可一键清除 |
| P3 | 批量回填、审查表、设置项、过期判定 | 批量预览后应用；可撤销；设置生效 |
| P4 | `auto:`/`manual:` DSL、智能画册开关、文档 | 限定符可检索；老画册成员不变；新画册可纳入 |

不实施：LLM 打标、自动标签入符印、扫盘时静默打标、给标签串加前缀。
