# 链接预览标题双层过滤设计 (Link Preview Two-Stage Title Filtering Design)

> 迭代基线：[2026-11-11-link-preview-component-filtering-design.md](./2026-11-11-link-preview-component-filtering-design.md)

## 目标与背景 (Intent & Why)

上一版组件级过滤将标题判定设为极度宽容（`title_is_meaningful` 阈值 `0.3`，仅拦截错误页/SPA 占位符），实际群聊观察中暴露出三类典型误放行，同时需要避免收紧后误伤有价值的带图预览：

- **应拦截的深链站点壳**（连同其通用宣传图/Logo 一起整条过滤）：
  - CVE：`db.gcve.eu/vuln/CVE-2026-134401` → `Vulnerability-Lookup` + 站点 Logo
  - UnWall：`unwall.app/www.newscientist.com/article/...` → `UnWall | Read Full Articles Without Paywalls` + 宣传横幅
  - Shared note：`.../my-shared-notes/?id=...` → `Shared note`
- **应拦截的无增量纯标题复读**（无图无描述时过滤）：
  - 懒猫微服：群友消息中已原封不动包含完整标题
  - Debian：`.../tracker/DSA-6575-1` → `DSA-6575-1`（URL 末尾原样可见的短编号，无语义和可读性增量）
- **应保留的正样本**：
  - openSUSE：标题相对 slug 经过编辑润色（即使群友已写中文摘要仍值得保留原文标题）
  - NASA：长连字符 slug 转为易读的自然语言标题 + 配图
  - Report URI：有效文章 + 直观信息配图（尽管标题与 slug 高度重合且群友有中文摘要）
  - CoolApk：`various的动态` + 教程长图（标题指明具体发帖作者，且配图有明确信息价值）

**核心原则**：
1. 区分**页面级无效/通用壳**（整条级联丢弃）与**信息级冗余**（仅在无图无描述的纯标题卡片下过滤）。
2. 因为机器人发送预览不带引用回复，存在延迟时发纯孤图容易丢失上下文指向；因此只要页面有效且存在配图（或有效描述），标题一律随图/描述保留作锚点图注。

---

## 方案对比 (Approaches Considered)

- **方案 A：双层标题判定（页面具体性 + 独立价值）+ 本地逐字去重（已选定）**
  - 同一次 Decisions API 请求中按需并发提问两道职责分离的标题题，无额外网络往返和图片下载延迟，精准覆盖全部 9 个样本。
- **方案 B：单题合并 Prompt + `has_image` 标志（未选定）**
  - 将“站点壳过滤”与“带图放宽冗余”混入同一道题，容易导致带站点宣传图的 CVE / UnWall 因 `has_image: true` 被误放行。
- **方案 C：方案 A + 多模态预览图视觉审图（未选定）**
  - 需在决策前下载并压缩每个链接的候选 OG 图送入视觉模型，增加延迟、带宽与视觉 token 成本；当前样本中的无效站点图已由方案 A 的深链站点壳级联短路覆盖，留待未来如有需要再叠加。

---

## 具体设计 (Design)

### 1. 本地启发式扩展 (`DecisionHeuristics.ts`)

保留现有 `isInvalidTitle`（404 / React App / Loading...）与 `isGenericIconUrl`，新增纯函数：

- **`isTitleRedundantInMessage(title: string | undefined, rawMessage: string): boolean`**
  - 剔除 `rawMessage` 中的 HTTP/HTTPS URL 后，对标题与剩余消息文本做轻量规范化（小写、空白折叠、首尾及常见全/半角标点归一）。
  - 为避免极短词（如 `"AI"`、`"Go"`）在普通句子中误命中，仅当规范化标题达到最小有效宽度（例如视觉宽度 ≥ 6）且被消息正文原样包含时返回 `true`。
  - **关键约束**：该函数仅标记“标题与消息重复”，**绝不**作为页面无效条件触发整条短路；仅当该预览既无候选图片又无描述时，才在本地直接过滤（免去无意义的 API 调用，同时在 OpenRouter 降级时仍生效）。

### 2. Decisions API 双层标题判定 (`DecisionFilter.ts`)

常量阈值调整：
- `DEFAULT_TITLE_SPECIFICITY_THRESHOLD = 0.5`（替代原 `0.3`）
- `DEFAULT_TITLE_STANDALONE_THRESHOLD = 0.5`
- `DEFAULT_THRESHOLD = 0.7`（描述实质性与充分性保持不变）

对每个通过本地启发式、且存在非空 `title` 的预览项 `key = preview_${index}`：

1. **第一关：`${key}_title_is_page_specific`（始终提问，阈值 `0.5`，失败则级联丢弃整条）**
   - **Instructions**：判定 `previews.${key}.title` 是否是 `previews.${key}.url` 对应具体页面的真实标题，而非错误/加载壳或全站通用名/首页标语/容器标签。
   - **Criteria True**：指明具体文章、媒体、帖子、作者动态（如 `various的动态`）或具体条目编号（如 `DSA-6575-1`）；若 URL 本身就是站点首页根路径，则站点名/标语也视为有效。
   - **Criteria False**：SPA/加载/错误占位壳（`React App`、`404 Not Found`、`Loading...`）；或**深链 URL**（指向具体文章/条目/记录）下仅返回全站品牌名、首页标语或静态容器名（如 `Vulnerability-Lookup`、`UnWall | Read Full Articles Without Paywalls`、`Shared note`）。
   - **裁决**：得分缺失或 `< 0.5` → 直接返回 `ScrapingFiltered`（连带丢弃 `description` 和 `image`）。

2. **第二关：`${key}_title_has_standalone_value`（条件提问，阈值 `0.5`，仅无图无描述时生效）**
   - **提问条件**：仅当 `!candidateImage && !isRedundantWithUserMessage` 时才生成该问题（有候选图时按既定策略直接随图保留标题，省 token 且避免误伤带图卡片；已命中本地逐字重复时无需再问模型）。
   - **Instructions**：假设仅展示 `previews.${key}.title`（无配图、无描述），判定其相对 `previews.${key}.url` 与 `user_message`（含用户附图时一并参照）是否提供有效语义增量或可读性收益。
   - **Criteria True**：相对 URL slug 经过编辑润色的标题（即使 `user_message` 已用其他语言概括了内容，如 openSUSE），或将长连字符/编码 slug 转为显著更易读的自然语言标题（如 NASA）。
   - **Criteria False**：与 `user_message` 已有文本逐字或近乎逐字重复（如懒猫微服），或仅是 URL 中已清晰可读的裸编号/短标识符原样复读（如 `DSA-6575-1`），既无语义增量也无可读性提升。
   - **裁决**：仅当 `!candidateImage && !survivingDescription`（最终退化为纯标题卡片）时检查独立价值——若命中本地逐字重复，或得分缺失 / `< 0.5`，则返回 `ScrapingFiltered`；若存在 `candidateImage` 或通过判定的 `survivingDescription`，则保留 `title`。

3. **描述判定与锚点底线（不变）**
   - `description_has_substantive_info`（`0.7`）与 `standard_is_sufficient`（`0.7`）逻辑不变。
   - 锚点底线不变：必须至少保留 `survivingTitle` 或 `candidateImage`。

### 3. 决策流摘要

```mermaid
flowchart TD
    A[Effective Preview] --> B{本地 isInvalidTitle?}
    B -->|是| X[ScrapingFiltered]
    B -->|否| C[本地剥离 isGenericIconUrl + 计算 isTitleRedundantInMessage]
    C --> D{无图且无描述且标题逐字重复?}
    D -->|是| X
    D -->|否| E[构建 Decisions 请求: Q1 必问 / 无图且非本地重复问 Q2 / 有描述问 Q3,Q4]
    E --> F{Q1 title_is_page_specific >= 0.5?}
    F -->|否| X
    F -->|是| G[评估 Description 与 expanded]
    G --> H{存在候选图 或 存活描述?}
    H -->|是| K[保留 Title + 存活组件]
    H -->|否: 纯标题卡片| I{非本地重复 且 Q2 >= 0.5?}
    I -->|是| K
    I -->|否| X
```

---

## 留给实现阶段的细节 (Builder's Calls)

- `isTitleRedundantInMessage` 的标点归一集合与最小宽度阈值细节（保证中英文全/半角问号、空格差异能稳定匹配，且不影响短词普通句子）。
- 现有测试 [DecisionFilter.test.ts](../../test/features/link-preview/DecisionFilter.test.ts) 中仍使用旧键名 `preview_0_title_is_meaningful` 的用例同步迁移至新键名，并补充覆盖全部 9 类样本场景（含深链站点壳级联丢图、本地逐字重复带图/无图分支、纯编号复读、带图跳过 Q2 等）的单元测试。
- 日志文案区分 `invalid/generic title`（第一关）与 `non-standalone title`（第二关），方便后续排查线上日志。
