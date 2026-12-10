# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）。本文只保留 D24–D32。

## 红线速查（D1–D16 一句话摘要，细节见归档）

- **D1 信息克制**：删比加值钱，只给改变出牌决策的信息；**D4** 三态（在手 / 未露面 / 已出）+ 一行汇总，不做概率云。
- **D9** 不确定写 `≤N`、只许「推测」（表里没有 ≠ 他没有）；**D10** 原型 `hits ≥ 3` 且高出 2 才换，不锁死也不裸重算。
- **D6/D11** 已出折叠（活跃 ≤6 / 已出 ≤2 / 其余 `+N`）；**D8** 明牌必须截断；**D13** 概率只进关键牌行且取整；**D15** 奥秘只计数不猜身份。

---

### D24 贴牌条：新增第四个窗口 `slotStrip`，槽位用实测比例，不写绝对像素

- **结论**：起手/发现的数据提示从面板搬到「每张牌正上方」，由一个独立窗口承载（`src/renderer/slotStrip.*`），一次只贴一套槽位。坐标全部按「占游戏客户区的比例」表达，落在 `src/core/choiceSlots.js`；窗口矩形 = 首尾卡片外沿，底边 = 卡顶上方 `CARD_GAP + FRAME_OVERHANG`（6 + 20 DIP，异形框避让，2026-12-10 真机加），高度上限 80 DIP。
- **比例来源**：三张 1920×1080 真实截图，纯 Node 解 PNG 后按卡牌绿边框做竖直边缘检测量出（后手 4 张中心 30.18/43.68/56.88/70.12%，卡宽 11.65%，卡顶 32.2%；发现 3 张中心 29.38/49.56/69.69%，卡宽 14.58%，卡顶 30.3%；先手 3 张中心 32.41/50.24/67.88%，间距 17.74%）。**先手 3 张原先是按后手间距推导的，实测比它宽 33%**——这一行是固定宽度铺开的，4 张挤、3 张摊开，不能互相套用。
- **理由**：炉石 UI 是定尺设计再整体缩放，比例天然跨分辨率；DIP 又天然跨 DPI 缩放。写成绝对像素在 1440p/4K/125% 缩放下全错。等间距断言容差给到 0.004（≈7.7px@1920），因为逐卡测量本身有 ±2px 噪声。
- **窗口约束（硬）**：`focusable: false` + `setIgnoreMouseEvents(true, { forward: true })` 常开，任何时刻不得挡住点选卡牌、右键、确认/隐藏。**这一条同时是 `AGENTS.md:10`「禁止随意新增独立窗口」的一次性特批**——理由是这个窗口的职责单一（只显示、不吃事件、不参与交互），塞进主窗口或侧栏都会破坏鼠标穿透/定位语义。
- **高度策略**：主进程按几何算高度上限并固定窗口尺寸，渲染层用 `bottom: 0` 底对齐、内容自适应——**不做「量高度再回传」的 IPC 往返**，避免窗口抖动和首帧空白。
- **拿不到炉石窗口矩形时的降级**：仓库里没有 `GetWindowRect`（P/Invoke 在本机沙箱不可验证），`options.txt` 也是过期数据（`graphicsfullscreen=True` + 1390x932 vs 实际 1920×1080 截图）。所以默认用 `screen.getPrimaryDisplay().bounds`，偏差用 `config.slotStripOffset {dx, dy}` 校准（只给平移，不给 scale），改完下一局生效。无边框全屏 / 独占全屏下这套比例直接成立。
- **被否**：把条塞进主面板（窗口跟着鼠标走，和卡片位置无关）；按 `options.txt` 读分辨率（数据不可信）；P/Invoke 取窗口矩形（沙箱内无法验证，且多显示器/缩放场景本身更复杂）。

### D25 发现选牌：只做 `GENERAL` + 三选一 + `CountMax=1`，只给本地可判定标签

- **结论**：`powerParser` 认 `ChoiceType=GENERAL` 且 `CountMin=1 CountMax=1`、收尾时**正好 3 个带 `cardId` 的选项**才出条（`discover:start` / `discover:end`）。条上只显示：费用、AOE 规格描述（`aoeSpec` 命中时）、卡牌类型（未命中时）、关键牌星标（AOE 表 / 解牌名单 / `focusCards` 命中）。**不给推荐结论**——发现是「按当前盘面挑一张」，本地没有能支撑结论的数据（延续 D1）。
- **判据为什么是「正好 3 个」**：`CountMax=1` 的单选还有别的来源（二选一抉择、对手选牌），用选项数把它们挡在外面；少于 3 说明日志被截断，多于 3 说明不是三选一，两种都不出条——贴错位比不贴更糟。
- **收尾条件**：非 GameState 行、`SendChoices` / `EntitiesChosen` 且 id 对得上、对局结束、新的选牌块开始。**不在 `flush()` 里无条件收尾**——日志按块追加，可能断在 3 个选项中间。
- **被否**：给「推荐拿哪张」（无依据）；做二选一/四选一（没量过坐标）；用 `CountMax` 当选项数（会误收尾）。
- **实施修正（2026-12-10 真机）**：① 枚举名是 **`GENERAL`** 不是 `GENERIC`（本机 36 次 `GENERAL`、0 次 `GENERIC`），写错导致一次都没发出来；② 块后跟的全是**非 GameState 行**，下一条 GameState 行要等玩家点完（实测 16 秒），所以「等下一条 GameState 行」等于永远不显示。合成夹具两条都测不出来，15 节已换成真实脱敏日志。

### D26 贴牌条显示期间，主面板不重复渲染起手卡片

- **结论**：`slotStripEnabled` 且贴牌条**正在显示** `kind === "mulligan"` 时，展开面板隐藏 `#mulliganGrid`（连 DOM 一起清空），换一行「起手建议已贴在卡牌上方」+「显示卡片详情」按钮；按钮只在本局内临时展开，离开选牌阶段自动复位。顶部栏（卡组切换 / vs 职业 / 胜率 / 战绩 / 设置 / 收起）与底部状态栏**保留**。
- **理由**：条上已经有每张牌的留/换 + 增益，面板再渲染一遍是同一批数据的第二次呈现；而面板独有的是**卡组级上下文**（换卡组、对位胜率、战绩入口），所以只砍卡片网格，不砍整块面板。
- **去重条件是「条真的在显示」而不是配置开关**：关掉开关、无数据、张数不匹配（`layoutFor` 返回 null）、校准偏出屏幕时，条并不存在，面板必须照常渲染。主进程用 `state.slotStripKey !== null` + `slotStripKind` 判断，随 `buildRendererState()` 下发。
- **为什么留按钮**：条是按实测比例贴的固定坐标，`slotStripOffset` 没校准或换显示器时可能贴歪，需要一条退路，否则面板会变成空壳。
- **被否**：整块面板变空（丢掉卡组切换与对位信息）；条显示时强制 mini（用户手动展开就是想看面板）；保留网格但把卡片缩小（同一信息两处不同密度，更容易误读）。

### D27 贴牌条字号放大，并按可用高度降级

- **结论**：主行 11px → **17px**（徽章 16px / 800、增益 16px / 800）、副行 10px → **13px**、费用徽标 17px、标签 14px；每个槽位加**半透明深色胶囊底框**（`rgba(2,6,23,.68)` + 1px 描边 + 阴影）。`MAX_STRIP_HEIGHT` **保持 80 DIP**，新增 `COMPACT_STRIP_HEIGHT = 48`：`maxHeight < 48` 时主进程下发 `compact: true`，CSS 退回 11px/10px 且去掉胶囊。
- **为什么不是调高上限**：起手条根本碰不到 80——真正的瓶颈是「横幅下沿到卡顶」的物理空隙：1080p 100% 只剩 71 DIP、125% 51 DIP、150% 38 DIP（DIP 随缩放变小，比例不变）。调高上限只会让 1440p+ 的发现条更贴近横幅，解决不了字小。
- **为什么必须降级**：放大后两行约 47 DIP，125% 只剩 4px 余量、150% 直接被窗口裁掉。降级由几何值决定，不写死 DPI 判断——主进程本来就在算 `maxHeight`。
- **底框而不是描边字**：卡面是高对比彩色插画，`text-shadow` 压不住；只有实心底框能在任何牌面上保证对比度。紧凑档去掉底框是因为那一档高度太紧，底框的 padding 会把内容顶出窗口。
- **被否**：用 `backdrop-filter` 毛玻璃（小窗口也有 GPU 成本，收益不明显）；按 DPI 写死字号（同一 DPI 下窗口高度也可能不同）；只加粗不放大（1080p 全屏下可读性改善有限）。

### D28 发现条接入线上 `发现牌胜率` 表（样本门槛 100 / 300）

- **数据事实（2026-12-10 核对线上与本地 shard）**：每套卡组的 shard 里带 `发现牌胜率: [{卡牌ID, 卡牌名称, 费用, 发现次数, 发现胜率(%), 胜率增益(%)}]`，**按发现次数降序 top-80 截断**。70 套卡组里 67 套有表，共 4191 条；`发现次数 ≥100` 的 1940 条、`≥300` 的 850 条。覆盖极不均：艾雅贼 80 条（最小一条仍有 204 次），直伤法只有 1 条。线上 `https://hs-mulligan.pages.dev/output/mulligan_arch_*.js` 已带该字段，**数据层零改动**。
- **结论**：发现条第二行显示 `★ 发现 56% +2.2%`。`发现次数 ≥100` 才出胜率（取整），`≥300` 才出增益；两条都不满足就留空，只保留关键牌星标。`发现` 二字不能省——这是「这张牌被自己发现到时」的胜率，和起手条的「抽到胜率」是两件事。
- **理由**：这是唯一能支撑「发现该拿哪张」的本地证据，且已按卡组条件化（同一张牌在不同卡组里发现价值不同）。300 的门槛与 `matcher.js` 的显著性门槛对齐，避免拿几十场的数据当结论（D1/D9）。
- **表是 top-80 截断的**：冷门选项查不到就留空，**不拿「抽到胜率」或别的口径凑数**——换个口径填上去，玩家会以为读的是同一个数。
- **被否**：给推荐结论（「拿这张」仍无依据，延续 D25）；三行排版（贴牌条高度放不下，起手条可用高度只有 71 DIP）；用 `先后手留牌` 的 `抽到胜率` 兜底（口径不同，属误导）。
- **后续**：实现时若发现三张全命中率过低，再评估是否要在条上说明「无数据」的原因，而不是放宽门槛。

**D25 实施修正（2026-12-10 第二轮）**：条上新增发现胜率与增益（见 D28），但**仍不给推荐结论**——显示的是「历史统计」，不是「这一手该拿哪张」。

**D28 实施修正（第三~六轮演进结论）**：曾试验全服兜底表（`discover_global.js`），因跨卡组均值无法反映当前卡组选牌价值于第五轮撤除；最终与站点 **方案 A1**（前 80 原样 + 第 81~600 名保留 `≥30` 次，`discover_sources.js` 零膨胀）联动定稿为纯本卡组三档：`normalizeCardId()` 双向剥 `CORE_` 前缀后匹配，**`≥100`** 出 `发现 XX%`（`≥300` 附增益），**`30~99`** 出小样本档 `发现 XX%·N`（`.disc-low` 次级色，不出增益），**`<30` 或查不到**显灰字 `无统计`（不留白）。同轮通过 `FULL_ENTITY - Updating` + 优先 `tracked.cardId` 修复「回溯（Rewind）」复用 ID 导致旧牌名滞留 Bug（2026-12-10 02:39 真实日志）。

### D29 本地实时出牌建议 Phase 1：完整战局快照 + `tacticalEngine` 拆分（2026-12-10）

- **目标**：补全 `Power.log` 盘面与资源字段，产出 `< 3KB` 精简 `boardSnapshot` 供后续本机 Ollama 3B/4B 复用；同时将超标豁免中的 `tacticalEngine.js`（35.9 KB）按职责拆回 `≤ 20 KB` 红线内并增强剧毒/复生/地标战术逻辑。
- **实现边界**：
  1. `powerParser.js` / `tagApplier.js` / `parserViews.js` 补齐 `DURABILITY`、`OVERLOAD_OWED`、对手可用/最大水晶、`opponentHeroPower`、`friendlyWeapon` / `opponentWeapon`、`friendlyLocations` / `opponentLocations`、以及 `LIFESTEAL` / `POISONOUS` / `REBORN` / `ELUSIVE` / `SILENCED` / `LOCATION_ACTION_COOLDOWN`；
  2. 新增 `src/core/boardSnapshot.js` 输出精简 `boardSnapshot`，通过 `trackerEngine.buildSnapshot({ boardState })` 挂载；
  3. 拆出 `src/core/lethalSolver.js`（剧毒过嘲讽与复生嘲讽求解）与 `src/core/playAdvisor.js`（剧毒/吸血/复生交换权重 + 地标占格扣除 `7 - minions - locations` + 就绪地标提醒不污染 `plan.plays`）；`tacticalEngine.js` 保留原导出契约并新增 `boardContext` 与 `buildBoardSnapshot` 转发，摘除 `LEGACY_OVERSIZE` 豁免；
  4. UI 复用 `#tacticalBar` / `#tacticalStepsBox`，在展开步骤顶部显示 `.tactical-context` 摘要行，不新增独立窗口；回归用例 `17-board-snapshot.js`。

### D30 本地实时出牌建议 Phase 2：本机 Ollama（`qwen2.5:3b`）教练（2026-12-10）

- **定位**：「本地规则算死账 + 本地模型当教练」——只要 `lethalSolver` 判定当前回合可斩杀，`shouldSkipAiCoach()` 一票否决直接跳过，**绝不调用 Ollama**，防止小模型漏斩或算错数。
- **架构拆分**（单文件 `≤ 20KB` / `src/core/` 零 Electron）：
  1. `src/core/aiCoach.js`：盘面指纹 `buildBoardSignature`、选择题型 Prompt 拼装 `buildCoachPrompt`（结合 `boardSnapshot` + `playAdvisor.alternatives` A/B 方案，硬控 `≤ 1200` 字符）、容错 JSON 解析与展示总字数 `≤ 60` 截断；
  2. `src/main/ollamaClient.js`：调用本机 `http://127.0.0.1:11434/api/generate`（`format` JSON Schema + `keep_alive: "10m"` + `num_ctx: 1024`），`AbortController` 6000ms 超时与新请求取消旧请求，超时/离线均静默回退；
  3. `src/main/coachController.js`：我方回合 600ms 防抖自动触发 + 手动按钮/`Alt+A` 触发 + 同盘面签名缓存；
  4. UI 复用 `#tacticalStepsBox` 内新增 `#aiCoachBox` 与设置抽屉 Ollama 配置项，零新增窗口；离线 mock 单测 `18-ai-coach.js`。
  5. **方案 1 增强（大局观 + 防复读）**：新增 `src/core/coachContext.js`，注入攻守角色定位（`inferTacticalRole`）与对手下回合费用段关键牌/AOE 预警（`buildOppWarning` 优先复用 `opponentPredictor.keyCards`、缺失回退职业曲线表）；`sanitizeCoachOrder()` 按实际手牌张数与可攻击随从数折叠小模型单张复读，并保留真 2 张手牌与「场上进攻 + 手牌打出」的合法同牌名步骤。

### D31 Phase 2 方案 2：「发现 / 抉择」实时 AI 推荐（2026-12-10）

- **选牌事件分轨**：`choiceParser.js` 保持原有 `discoverCards`（仅 3 张用于贴牌条）零回归，同时为 2~4 张 `ChoiceType=GENERAL`（发现/抉择/探底，严格排除 `MULLIGAN`）发射 `choice:start` / `choice:end`，并在 `TURN` 切换时强制清理。
- **模块与竞态优先级**：新增纯 Node `src/core/discoverCoach.js`（剥离 HTML 标签 `≤ 30` 字效果、复用 `coachContext` 大局观、Prompt `≤ 900` 字、整数 `pick` 范围校验、`num_predict: 64`）；`CoachController.onDiscoverStart()` 触发瞬间立即 `abort()` 在途普通出牌请求，选完后立即恢复原普通建议或斩杀展示；`#trackerCoachCard` 用亮青色 `#38bdf8` 区分发现态，离线测试见 `19-discover-coach.js`。

### D32 AI 教练输出防胡说：数字天书一律判废、理由在标点处收尾（2026-12-11）

- **问题（实战截图）**：`qwen2.5:3b` 在普通出牌建议里偶发把 `order` 写成 `"1-3-2-4-5-6"`——纯位置序号，玩家无法执行；`reason` 写到 30~40 字，被 `trimEllipsis` 从中间切断成半截 `...`。
- **判废三条（`sanitizeCoachOrder`）**：① 含连续数字链（`1-3-2`）；② 去掉数字/标点/空格后中文 `< 2` 字；③ 既未命中当前手牌名、场上随从名、地标名，也不含动作词（英雄技能/解/打脸/地标/空过/站场…）。任一命中 → **换成 `pick` 对应 `alternatives` 的本地中文步骤**，模型原文不展示。
- **为什么不「修补」模型文本**：3B 的序号是位置指代，起点是 0 还是 1、算不算英雄技能都不确定，没有牌名就还原不出可执行动作；而 `playAdvisor` 早就算过同一套方案，取它的 `steps` 是唯一有依据的文本。判据宁可偏严——误杀的代价只是「用本地推荐」，漏放的代价是玩家照着天书打。
- **兜底也受限**：`fallbackOrderFromAlternatives` 以 `MAX_ORDER_CHARS(22)` 为上界，先拼 3 步 → 再剥「打出 / 费用括号」压缩 → 仍超则退回 `summary`。上限原来写 24，比展示上限多 2 字，导致 23~24 字的兜底又被下游切出 `…`；现在该常量只在 `coachContext` 定义一处、`aiCoach` 引用。
- **`reason` 收尾**：`trimNatural()` 从尾部往前找 `。！？；，`，命中即在该处收（句末标点保留、逗号丢弃）；预算内找不到标点才退化成 `…`。`MAX_REASON_CHARS` 38 → 22，与 Prompt 里的「22 字内」对齐，卡片上稳定两行。
- **被否**：让模型「重写一遍」（3B 重试仍胡说，还多一次 6s 超时风险）；把序号映射成第 N 张手牌（序号语义不明，映射错比不显示更糟）；只在 UI 层过滤（`parseCoachResponse` 是唯一出口，放 UI 会漏掉缓存态与发现态）。
- **已知残留**：`order` 被换成本地步骤时，`reason` 仍是模型原话，可能和步骤对不上（只影响措辞，不影响可执行性）。连理由一起换等于放弃模型判断，暂不做。
