# 决策归档 4：D39（2026-12-11）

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

