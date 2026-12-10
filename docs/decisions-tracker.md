# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D37 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)。本文保留 D38–D39。

## 红线速查（D1–D16 一句话摘要，细节见归档）

- **D1 信息克制**：删比加值钱，只给改变出牌决策的信息；**D4** 三态（在手 / 未露面 / 已出）+ 一行汇总，不做概率云。
- **D9** 不确定写 `≤N`、只许「推测」（表里没有 ≠ 他没有）；**D10** 原型 `hits ≥ 3` 且高出 2 才换，不锁死也不裸重算。
- **D6/D11** 已出折叠（活跃 ≤6 / 已出 ≤2 / 其余 `+N`）；**D8** 明牌必须截断；**D13** 概率只进关键牌行且取整；**D15** 奥秘只计数不猜身份。

---

### D33–D37 已归档

AI 教练回合内新牌入脑静默重算（D33）、语气拟人化 + 温度 0.35（D34）、默认模型升 7B + 超时 10s（D35）、英雄技能降权 + 出牌步骤竖排（D36）、读牌面效果 + 自主方案 C（D37）——全文见 [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)。结论仍在生效。

### D24–D28 已归档

贴牌条窗口与槽位（D24）、发现选牌判据（D25）、面板去重（D26）、字号放大与 `compact` 降级（D27）、发现牌胜率与样本门槛（D28）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D29–D31 已归档

出牌建议 Phase 1 战局快照与 `tacticalEngine` 拆分（D29）、本机 Ollama 教练与 A/B 选择题（D30）、发现/抉择实时推荐（D31）——全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。结论仍在生效，操作红线见 `HANDOFF.md` §1。

### D32 已归档

输出防胡说（数字天书判废 / 理由在标点收尾）全文见 [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)；结论仍在生效，操作红线见 `HANDOFF.md` §3。

### D38 AI 教练手牌三修：逗号拆步 / 效果完整度 / 动态状态（2026-12-11）

- **问题（三个独立 bug）**：① `伊瑟拉，翡翠守护巨龙` 被拆步正则切成两步，卡片上出现「2. 翡翠守护巨龙」这种不存在的牌；② 效果上限 22 字把「消耗过 4 点法力值」这类触发条件整段砍掉；③ 手牌会被减费/加身材/贴词条/挂附魔，静态牌面看不出来，模型按印刷值算费用就算错。
- **拆步：占位保护，不取消逗号兜底**。直接删掉 `,`/`，` 分隔符最省事，但模型确实偶尔用「，」连步骤。做法：拆步前扫 `allNames`（手牌 / 可攻击随从 / 地标，长度降序），把**落在完整牌名内部**的逗号换成哨兵 `\u0001`/`\u0002`，拆完还原；牌名外的逗号照旧是分隔符。渲染层 `renderOrder()` 本来就只按箭头拆，未改。
  - **被否**：判断「整段是不是一个牌名」——模型写「激活，伊瑟拉，翡翠守护巨龙」时整段不是牌名，判不出来。
- **效果 22 → 58 字**：22 字对「造成 6 点伤害」够用，对带前置条件的牌（法力渴求 / 消耗过法力值 / 本回合已施法）就是灾难。`stripCardText` 顺带整段删掉 `.preview` 的动态计数占位 `（还剩{0}点！）`——留半截括号反而误导。
- **全手牌注入（推翻 D37）**：D37 只给 `cost <= budget` 的牌补效果，理由是「打不起的牌不该被规划」。但漏掉了最重要的一类配合：**「先花法力把它减费/等法力渴求，再打出」**——模型不知道它有什么效果，就永远想不出这条线。改为全补，`budget` 降级成「压缩优先级」。
- **压缩阶梯**：常规上限 1350 → **1600**，极端 1600 → **1800**。超 1600 先走阶梯 ①：只砍「当前法力打不起」那几张的效果（`buildHandText(..., "playable")`），场面与【备选】原样保留；仍超走阶梯 ②：效果全砍 + 压场面与大局观（`"none"`）；最后 `clipText` 到 1800。**实测满场满手（10 张 × 58 字效果）约 1500 字，通常不触发**，这个阶梯是安全阀不是日常路径。
- **数据源双轨**：主源 `card_texts.js` 只有 627 张（爬虫抓到的），新版本卡（如「费伍德树人 `CATA_131`」）根本没有。加兜底源兄弟仓库 `.preview/cards.latest.json`（8342 张，7476 条有 `text`），**只补主源缺的键**，`text` 用 `@` 分隔多状态变体，取第一段。两个源都坏就是空 Map，绝不抛。
  - **被否**：只用 `.preview`（3.4MB JSON，解析贵一个量级，且是临时目录）；全量覆盖主源（主源是爬虫清洗过的短文本，更适合塞 Prompt）。
- **手牌动态状态**：`tagApplier` 补 `ATTACHED` → `parserViews` 按 `CARDTYPE=ENCHANTMENT && ATTACHED=<目标ID>` 归堆挂到 `enchantments`，**同时把附魔实体剔出 `friendlyHand`**（它们跟着被附魔的牌躺在 `HAND` 区，不剔就会凭空多出手牌数、`handCount` 虚高）。`compactHandCard` 增出 `atk`/`hp`/词条布尔/`base{cost,atk,hp}`/`enchantments`。新纯函数 `formatCardDynamicState(card, baseMeta, effectOf?)` 只输出**与印刷值的差量**：`2费(原4费)`、`5/6(原3/4)`、`[圣盾/嘲讽]`、`[强化:黑暗之赐]`，整体压 25 字，**无变化返回空串**（一条手牌多一个空格都不加）。
  - **离场清理靠快照重建**：`getBoardState` 每次从实体表重算，牌打出后手牌条目消失、附魔自然跟着没了，不需要额外的清理钩子。
  - **印刷身材从哪来**：站点 `dbf-map` 每行只有 `[cardId, name, cost, type, ...]`，没有攻击力/生命值。`loadCardTextIndex` 顺手建 `baseStats`，`applyCardBaseStats()` 在 `loadOnlineData` 之后补进 `dbf-map` 索引，**只补缺字段**，不覆盖 `name`/`cost`/`type`。离线时 `5/6(原3/4)` 不显示（`2费(原4费)` 不受影响）。
  - **被否**：给 `buildBoardSnapshot` 加 `cardTextIndex`（要从 `trackerEngine` 一路透传，且 core 不该知道文本）；在 `parserViews` 里存附魔中文名（那里没有 `cardIdIndex`）。
- **测试**：新增 `sections/18c-ai-coach-state.js`（从 18b 拆出守 20KB 红线）10 组；`18b` 第 9 组断言**反转为「打不起也要补效果」**。
- **已知残留**：`.preview` 是临时目录，被清理后新卡效果会静默消失（`baseStats` 同理，退回只显示费用差量）；附魔只取第一条显示，多条附魔会漏。

### D39 黑暗帝国「拼装」随从解析与 Prompt 注入（2026-12-11）

- **问题**：`拼装` 是黑暗帝国的关键词——打出的随从会把**另一张随从牌的效果**拼到自身上（「F3TCH3R 寻回机：战吼：拼装一张法力值消耗为（4）的随从牌」）。拼完之后，随从的 `cardId` 还是原卡的，**牌面文本却不再是原卡的**。教练只看 `cardId` → 效果文本，就会按「鸭妈妈 = 召唤三只小鸭子」来规划，实际它可能已经是「暮光神锤 = 亡语召唤 4/2 元素」。
- **日志证据（实测 `Hearthstone_2026_12_11_00_36_42`）**：产物 鸭妈妈 `EDR_492` 身上同时出现三条 tag——
  - `ASSEMBLED_MINION=1`（是拼装产物）
  - `CRAFTABLE_SECOND_HALF_DBID=126892`（组件的 **dbfId**，反查确认是「暮光神锤 `CORE_OG_031`」）
  - `4973=169`（组件的**实体 ID**，169 就是那张暮光神锤）
  三条指向同一个组件，所以互为兜底，不是三选一。
- **解析链路**：`tagApplier` 落三个字段（`assembledMinion` / `craftableSecondHalfDbId` / `assembledComponentId`）→ `parserViews` 把 `4973` 指向的组件实体 `cardId` 也带上，挂成 `assembled: { dbId, componentId, componentCardId }` → `boardSnapshot.compactAssembled()` 用 `dbfIdIndex`（站点 dbf-map，`dbfId -> {cardId, name}`）反查出 `{ dbId, cardId, name }`。
- **优先级**：`CRAFTABLE_SECOND_HALF_DBID` 优先于 `4973`。原因很实际——组件实体打出后就离场了，`4973` 指向的实体可能已经查不到 `cardId`，而 dbfId 是印在产物身上的，一直在。
- **降级**：两个都拿不到就留空，展示层输出 `[拼装]`。**不塞牌号**（`CORE_OG_031` 对模型没有意义），但「这牌是拼出来的」本身是决策信息，不能整段丢掉。
- **`text` 在哪一层解析**：快照只带 `{dbId, cardId, name}`，效果摘要由 `formatCardDynamicState()` 的 `effectOf(cardId)` 在格式化时补。原因：`buildBoardSnapshot` 跑在 `trackerEngine` 里，拿不到 `cardTextIndex`，硬透传会让 core 层的 `boardSnapshot` 反过来依赖文本库，破坏分层。
- **Prompt 形态**：`[拼装:暮光神锤/亡语：召唤一个4…]`。`MAX_DYNAMIC_STATE_CHARS` 25 → **30**：拼装标注单独就要 20 字上下，25 字会和词条互相截断。展示顺序 cost → 身材 → 词条 → 拼装 → 附魔，拼装排在词条之后（词条最多 3 个短标签，先保住）。
- **测试**：新增 `sections/18d-ai-coach-assembled.js`（从 18c 拆出，18c 加完就 20.1KB 破线）：日志三 tag 落库 + `4973` 兜底 cardId / dbfId 反查中文名 / `[拼装:名/效果]` 标注与 30 字上限 / 缺词库降级 `[拼装]` / Prompt 手牌行真的带上标注。
- **被否**：
  - 用 `4973` 当主键——组件实体离场就查不到，dbfId 才是稳定标识；
  - 把组件效果**替换**原卡效果文本——拼装是「原卡 + 组件」的叠加语义，替换会丢掉原卡的战吼/亡语；
  - 在 `parserViews` 里直接查中文名——那里没有 `dbfIdIndex`，只能搬原始事实。
- **已知残留**：站点 dbf-map 若没有该 dbfId（新卡首日），会退到 `4973`；组件实体也查不到就只剩 `[拼装]`。多个组件（多段拼装）只显示第一个。
