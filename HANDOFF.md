# HANDOFF.md (2026-12-11)

## 0. 当前架构（找代码从这里进）

- 三层：`src/renderer`（悬浮窗 + 双侧记牌窗）← 100ms 节流 IPC ← `src/main`（Electron）← `src/core`（纯 Node，**禁引 Electron**）。
- 数据：`dataClient` 线上 `hs-mulligan.pages.dev` + 兄弟仓库本地 payload（`mulligan_data.js` / `card_texts.js`），双源选新、只读。
- 记牌器：`powerParser` → `trackerEngine` → `opponentPredictor`（三态 + 原型锁定）→ `renderer/tracker.js`。
- 贴牌条：`powerParser`（起手 / 发现）→ `matcher` / `slotAdvisor`（含发现牌胜率）→ `choiceSlots`（几何）→ 独立窗口 `renderer/slotStrip.js`。
- **模块归属**：`powerParser` 只剩行管线/实体表/块解析（`choiceParser` 选牌状态机 / `tagApplier` 落库 / `gameLifecycle` 结算 / `parserViews` 投影）；`trackerEngine` 的归类与卡牌行在 `entityScan` / `cardRowBuilder` / `cardMeta`；`tacticalEngine` 拆出 `boardSnapshot` / `lethalSolver` / `lethalSearch`（有界 DFS）/ `lethalActions`（手牌→动作池）/ `playAdvisor`。
- **AI 教练**：`aiCoach`（守门/指纹/Prompt/解析/费用闸）+ `coachContext`（人设、攻守定位、AOE 预警、防复读）+ `coachSteps`（steps 命令清洗）+ `cardDynamicState`（手牌差量：减费 / 身材 / 词条 / 拼装 / 附魔）+ `discoverCoach` + `cardTextIndex`（双源词库）+ `ollamaClient` / `coachController` + **`postgameReview`（局后复盘：局中记录 → 分歧筛选 → 单次请求）**。
- 规格表（**生成物，勿手改**）：`aoeSpec.js`（456 条群体解牌）、`secretSpec.js`（118 印刷 → 31 标准）。
- 测试：`scripts/replay/index.js` 编排 `sections/01..19`；新用例进对应分节，工具放 `helpers.js`，跨节状态走 `ctx`。

## 1. 近期核心改动（D41–D43；更早见 §6）

**全套图标统一为瑞士暗黑印刷风（2026-12-11，D43）**

- **一套资产三处复用**：`scripts/gen-icons.js` 纯 Node 零依赖（zlib + 自写 CRC32 / ICO 目录）生成 `assets/icon.png`（256×256）与 `assets/icon.ico`（256 + 32 两帧 PNG-in-ICO），`npm run gen:icons` 可重生成。零网络请求。
- **视觉契约**：`#0E0E0F` 深炭实底 + `#E8E4D9` 纸白几何卡牌（圆角卡框 / 内嵌菱形 / 文本横杠）+ 右下 `#D93829` 朱红圆点；4× 超采样抗锯齿，缩到 32×32 仍可辨。
- **托盘空白修复**：弃用旧的 16×16 data URL，`main.js` 改 `nativeImage.createFromPath(ICON_PATH)`，`isEmpty()` 直接抛错；三个 `BrowserWindow`（主窗 / 双记牌窗 / 贴牌条）全部带 `icon`。
- **验收**：smoke 增断言 PNG 与 ICO 都能被 `nativeImage` 解码且非空。

**复杂过墙斩杀搜索 + 斩杀找牌闭环（2026-12-11，D42）**

- 明细见 [`handoff-archive-2.md` §D42](./docs/handoff-archive-2.md)：有界 DFS 过墙斩杀（圣盾破盾/复生补刀/Buff·法强·跳费交错）+ `isNearLethal` 三类触发 + 出牌【斩杀警戒】与发现【斩杀找牌 · 剩 X 费】费用硬闸。

**steps 操作命令协议 + 禁空打跳费牌 + 空场反幻觉（2026-12-11，D41）**

- 明细见 [`handoff-archive-2.md` §D41](./docs/handoff-archive-2.md)：Schema 改 `steps: string[]`（`→` 拼接退役）/ `coachSteps` 收任意形态 / 幸运币与激活改当费用来源且禁止白打 / 空场写 `空(无随从)` 并两道拦截解怪话术。

**局后关键分歧回合复盘（2026-12-11，D40）**

- 明细见 [`handoff-archive-1.md` §D40](./docs/handoff-archive-1.md)：`postgameReview` 局中轻量记录 → 四类分歧判定 → 3 条上限筛选 → 单次 18000ms 请求 → 本地兜底；复盘口径**不进任何统计**。

**黑暗帝国「拼装」随从解析 + Prompt 注入（2026-12-11，D39）**

- 明细见 [`handoff-archive-1.md` §D39](./docs/handoff-archive-1.md)：三 tag 互为兜底（`ASSEMBLED_MINION` / `CRAFTABLE_SECOND_HALF_DBID` 优先 / `4973`）→ 快照挂 `assembled` → `[拼装:组件名/效果]`，查不到降级 `[拼装]` 绝不塞牌号。

**AI 教练手牌三修：拆步 / 效果完整度 / 动态状态（2026-12-11，D38）**

- 明细见 [`handoff-archive-1.md` §D38](./docs/handoff-archive-1.md)：逗号拆步占位保护 / 效果 22→58 字 + 全手牌注入 / 双源词库 627→6652 张 / `formatCardDynamicState()` 只输出差量 / 附魔实体剔出 `friendlyHand`。

## 2. 真实未闭环待办

- **UI 真机目视**：贴牌条放大后会不会压横幅、`slotStripOffset` 补多少、1080p 17px 够不够、125%/150% 缩放时 `compact` 是否真切过去；奥秘候选 `+7` 会不会截断、三行同现时右窗高度是否可接受。
- **桌面快捷方式图标待手动生效**：仓库原本没有创建 `.lnk` 的脚本，`package.json` 也没有打包图标配置；本机安全策略拦截了 COM 调用，现有 `炉石留牌助手.lnk` 的 `IconLocation` 尚未改写。需在本机手动执行一次（命令见 §5）。
- **7B 实战延迟未验证**：实测都是关掉炉石跑的（5.0GB/6G、`16%/84% CPU/GPU`），开游戏后 VRAM 争用可能把更多层推到 CPU，必要时改回 3b。
- **`main.js` 89.8KB（豁免中）**：`seedSmokeFixtureData` + `runSmokeTest` 约 35KB 可整体搬走；其余豁免 `app.js` / `deviationTracker.js` / `styles.css`。
- **兜底后 `reason` 与 `steps` 不同源**：步骤被换成本地版时理由仍是模型原话，可能对不上（只影响措辞）。
- **发现牌胜率的覆盖上限（已知边界）**：只查当前卡组（站点 A1 已扩到前 80 + 81~600 中 `≥30` 次），`30~99` 小样本档，`<30` 或查不到显示 `无统计`。两项待观测口径见 [`handoff-archive-1.md` §验收口径](./docs/handoff-archive-1.md)。
- **手牌差量依赖 `dbf-map` 补字段**：`applyCardBaseStats()` 只在 `loadOnlineData` 成功后执行，且只补 `atk`/`hp`；离线/拉取失败时 `5/6(原3/4)` 这类差量会静默不显示（`2费(原4费)` 不受影响，`cost` 本来就有）。
- **静默重算的「旧建议有效期」要真机看**：新牌进手到新结果回来（最长 12s）之间卡片仍显示上一条建议，玩家可能照着出牌。若觉得误导，改成轻量 `loading`。
- **复盘判据的已知边界**：`card:played` 只覆盖本地手牌→战场的打出，`attacksMade` 靠结算盘面 `numAttacksThisTurn > 0` 反推——攻击后死掉的随从会让 `pass` 误报；判据宁可偏严（少报）。复盘卡长在展开面板里，不点「收起」会一直停在展开态，直到下一局 `game:create` 自动清空。
- **斩杀搜索的覆盖面（已知边界）**：`lethalActions` 只认表里列出的牌（硬解 9 / AOE 4 / 法强 3 / Buff 4，直伤沿用 `lethalSolver` 表）；表外的发现牌 / 随机伤害 / 复制 / 减费爆发不建模，靠【斩杀警戒】让 7B 自己算——**警戒是提醒不是结论**，红卡仍以本地 `found:true` 为准。AOE 不折算打脸。`isNearLethal` 的 15 血 / 差 4 伤是手感值，偏了先调常量。

## 3. 关键坑点 / 红线

- **严禁**写兄弟仓库 `hearthstone-firestone-scraper`（只读消费 payload）；`src/core/` 禁引 Electron 依赖；单文件 `≤ 20000` 字节。
- **复盘口径不许混进统计**：`deviationTracker` 的偏差率只算客观错（空过/白打币/该换没换/漏斩）；`postgameReview` 的「打法偏离」带主观色彩，**只用于局后讲故事，不许进任何胜率 / 偏差率口径**。反过来也别把偏差率塞进复盘 Prompt 当结论。
- **斩杀搜索宁可漏报，绝不误报**：`lethalSearch` 只在**真构造出一条能赢的线**时才 `found:true`，且必须给出可执行的中文步骤。任何「上界算够、实际打不出」一律判否——红卡玩家会照着打，错一次就废掉整个教练的可信度。预算耗尽（`aborted`）必须当「没找到」，不能当「不可能」写进 Prompt。
- **两层证据权重不能给反**：对位 140~300 场（±8pp）vs 基准 1000~2000 场；小样本只能「提示」，不能「改判」。
- **节流推送 + 立刻结束 = 最后一帧丢失**：对局结束才用得上的数值必须由 `endGame({finalBoard})` 自带，不能依赖上一次 100ms 推送。
- **对手挂奥秘时日志不泄露 `cardId`**：只能给候选，不能当结论写。**`zone === "SECRET"` 不等于奥秘**（任务/支线同样占这个区），唯一可靠判据是 `tag=SECRET value=1`。
- **贴牌条任何时候都不能吃鼠标**：`focusable:false` + `setIgnoreMouseEvents(true)`，`showSlotStrip` 每次显示都要重申穿透。槽位张数对不上就不贴（`layoutFor` 返回 `null` 必须收起）。
- **`ChoiceType` 只有 `GENERAL` 和 `MULLIGAN`**，没有 `GENERIC`；写错不报错、只是永远匹配不上。
- **附魔实体跟着被附魔的牌躺在 `HAND` 区**：不按 `CARDTYPE=ENCHANTMENT` 剔掉，`friendlyHand` / `handCount` 就会凭空多一张。手牌附魔只能靠 `tag=ATTACHED value=<目标ID>` 认，`tagApplier` 已落 `attachedTo`。
- **发现选牌不能用 `CountMax` 当选项数**（`CountMax=1` 却有 3 个选项），收尾只有「块结束」和「已攒够 3 个」。**发现块后面没有 GameState 行**：`WaitThenShowChoices` 之后要等玩家点完（实测 16 秒），「等下一条 GameState 再定稿」等于永不显示。
- **带 `cardId` 的选牌块属于本地玩家**（对手是 `UNKNOWN ENTITY`）；`DebugPrintGame` 的 `UNKNOWN HUMAN PLAYER` 反而是对手，容易看反——用 `SendChoices` 确认。
- **回溯复用实体 ID 时选牌括号里是旧值**：必须先用 `FULL_ENTITY - Updating` 更新实体表，并让 `tracked.cardId` 优先于行内 `cardId`。**触发后的奥秘会拿到真 `cardId` 再进 `GRAVEYARD`**，不特判就会污染「已出」并白扣牌库。
- **`dbf-map` 的 `isDamage` 不能判 AOE**、**AOE 五类措辞**、召唤失调/`availableMana` 口径/日志 `tag` 噪声——全文见 [`handoff-archive-1.md` §日志解析坑点](./docs/handoff-archive-1.md)，改 `aoeSpec` / `powerParser` / `playAdvisor` 前必读。
- **应用运行中会整体重写 `deviation-log.jsonl`**（`endGame` 用内存 records 覆盖），迁移数据前必须先退出应用。
- **改完 `src/core` 必须重启**：Electron 启动即加载进内存，否则测的是旧逻辑。本机 smoke 必须带 `env -u ELECTRON_RUN_AS_NODE` 前缀，否则 `electron .` 退化为纯 Node（`app.setPath` undefined）。
- **其余仍在生效的旧规矩**：`logLocator` 按盘符枚举 `{C..G}:\Battle.net\Hearthstone\Logs`；`consumed` 与 `knownHand` 必须拆开（否则明牌被当已出），行数上限 活跃 ≤6 + 已出 ≤2 + `+N`，`oppDiscardCount` 只在 `cardId` 为空时计数；关键牌概率取整写进行内（穿透窗口弹不出 `title`）；原型锁定 `confidence !== low` 时建立、换原型需 `hits ≥ 3` 且高出 2。
- **「3 局全输 + 0 偏差」是设计边界不是 bug**：这四类判据解释不了输法（曲线 / 节奏 / 留牌），别再去「修」它。
- **【常驻规矩】文档自动滚动归档**：任何批次**在写文档前先量体积**——`HANDOFF.md > 15KB` 或 `docs/decisions-tracker.md > 16KB` 时，**无需询问用户、直接自动执行滚动归档**：把最早的已完结批次整段迁进对应 `*-archive-N.md`；若当前归档文件迁入后将超 18KB，则新建 `archive-(N+1).md` 并同步更新索引。腾出空间后再写本轮内容。收口汇报只写一句「已自动滚动归档 Dxx」，**不再提示用户手动归档**。（`HANDOFF.md` 的 12KB 是理想值，15KB 是强制归档线；钩子硬上限 20KB / 5000 token。）
- **`HANDOFF.md` 只写摘要**：明细先进 `docs/handoff-archive-*.md` 与 `docs/decisions-tracker*.md`。

## 4. 测试状态

- `npm run replay:test`：退出码 **0**，1~19 节全通过（`18` 防胡说 + Prompt 语气/长度/协议；`18b`–`18f` 见 §6 归档；**`18g` D42 搜索本体**：破盾文案 / 复生补刀 / 随从不够不报斩 / 法强·Buff·跳费顺序斩杀 / 不用跳费就不许塞 / 预算 `aborted` / 根节点剪枝 / 战术引擎接入；**`18h` D42 Prompt 侧**：`isNearLethal` 三类触发与三种不触发 / 警戒文案含甲与墙数 / 出牌 Prompt 注入与远离时不注入 / 发现 Prompt 的 `+N跳费` 与 `≤N 费` 硬闸；`19` 发现解析与抢占竞态）。
- `npm run smoke`：退出码 **0**，自动 `app.exit(0)`（**D43 起**先断言 `assets/icon.png` 与 `assets/icon.ico` 都能被 `nativeImage` 解码且非空；随后含 `#trackerCoachCard` 发现态↔普通态、竖排 2 行、方案 C 标题、离线渲染、斩杀置顶；**D40 起**再跑「记录漏斩 → 离线 stub → 本地兜底卡片」，断言 `#postgameCard` 可见、标题带「本地」、有 T 号条目，点「收起」后隐藏并缩回迷你条）。
- `npm run check:size`：**PASS**，107 个文件全部 `≤ 20000` 字节（豁免中的 4 个历史超标文件见 §2；`lethalSearch` 19.5KB 时已拆出 `lethalActions`，现 14.2 / 6.0KB）。
- 真实 `userData` 未被污染：`match-history.json` 15 局（7 胜 8 负）、`deviation-log.jsonl` schema 2 共 7 条（0 偏差）；那 7 局是旧进程写的，`boardRefresh` 一条都没有属正常。**赛制钉死标准**（D23）：`dataClient` 没有模式字段，狂野对局会看到标准候选，属已知偏差。

## 5. 常用命令

- `npm run replay:test` 离线回归 / `npm run replay:stream` 实时流模拟；`npm run check:size` 体积钩子（提交时自动跑暂存区）
- `env -u ELECTRON_RUN_AS_NODE npm run smoke` 冒烟（本机必须带前缀）
- `npm run gen:icons` 重生成 PNG/ICO 资产（纯 Node，无网络）
- `node scripts/gen-{aoe,secret}-spec.js --review` 规格表核对，只打印不写盘
- 桌面快捷方式图标（本机 COM 被安全策略拦截，需手动一次）：`$sh = New-Object -ComObject WScript.Shell; $p = Join-Path ([Environment]::GetFolderPath('Desktop')) '炉石留牌助手.lnk'; $s = $sh.CreateShortcut($p); $s.IconLocation = "$((Resolve-Path './assets/icon.ico').Path),0"; $s.Save()`；再重启 explorer 刷新缓存。
- 本地备份 remote `local` → `D:/backups/hs-mulligan-overlay.git`（裸仓库，`master` 已设 upstream）；提交完顺手 `git push local`

## 6. 历史归档索引

- **`docs/handoff-archive-1.md`**：D17–D40 明细原文（贴牌条 / 体积债 / 可读性 / 回溯 / 奥秘 / AI 教练 D29–D40）+ 日志解析坑点（含「拼装」Tag 特征）+ 批次表 A–N。
- **`docs/handoff-archive-2.md`**：D41 steps 协议明细 + D42 斩杀搜索明细。
- **`docs/decisions-tracker.md`**：D41–D43 决策全文（含被否方案）；`archive.md` D1–D23、`archive-2` D24–D32、`archive-3` D33–D38、`archive-4` D39–D40。
- 更早的一切查 `git log`。
