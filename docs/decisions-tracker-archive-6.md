# 决策记录归档 6：D45–D47（2026-12-11）

> 承接 [`decisions-tracker.md`](./decisions-tracker.md) 的滚动归档（该文超 16KB 时自动迁出最早已完结批次）。以下结论**仍在生效**，操作红线见 `HANDOFF.md` §3。

### D45 自主战术定调：四态 + 两回合叫杀 + 防关键回合（2026-12-11）

- **问题**：`inferTacticalRole` 只会给一句中文定位（保血解场/主动抢血/控场防返场），颗粒太粗——「血 10 但对面空场」和「血 28 但对面 15 场攻」都给「保血解场」；而且这条定位只在【大局观】里出现，7B 读到第 5 条规则时早忘了。更关键的是没有「我这两回合能不能收」这个概念：明明 10 场攻 + 手里火球够杀，模型还在换怪。
- **方案**：新增 `core/tacticalPosture.js`，本地把局面压成**四态**：`DEFEND 保命` / `TWO_TURN_LETHAL 叫杀` / `RACE 抢血` / `TEMPO 运营`。四态各自对应一句「这回合第一优先级」，放在出牌 Prompt 的 header 第 2 行（紧跟人设、先于所有 steps 规则）——7B 一次只记得住一句，位置比措辞重要。
- **两回合叫杀的口径**（用户选定「明面伤 + 下回合预估」）：本回合明面伤 ≥ 敌有效血 60%，且 `明面伤 + 下回合可补直伤 ≥ 敌有效血`。不建模对手回血/叠甲/嘲讽，因为那会让判定变成「猜」，而这只是定调不是斩杀结论——真斩杀仍归 `lethalSearch` 的 `found:true`。
- **优先级顺序踩过的坑**：第一版把「对面残血抢脸」放在「两回合叫杀」之前，导致 `10 场攻 + 火球 6 vs 16 血`（标准叫杀）被判成抢血。现在顺序是 **保命 → 叫杀 → 抢血 → 运营**，且抢血内部先判「对手反杀线」再判「对面残血」——已经叫杀的回合不能被「对面血少」抢走。
- **保命阈值改过一次**：原 `敌场攻 ≥ 我场攻 + 3` 会把 `8 vs 12` 这种还能换回来的场面判成保命，7B 于是整回合只解场不敢抢。改成 `≥ 我场攻×2 + 5`，只抓真正压不住的局。
- **`estimateBurn` 排序改过一次**：原按「便宜优先」装预算，4 费预算时先塞 2 费寒冰箭(3) 就塞不下 4 费火球(6)，算出 3 伤 → 漏叫杀。改成**伤害高的先装**：装不下两张时，宁可只算一张高伤。
- **防关键回合**：与 `coachContext.buildOppWarning` 分工——那条讲「具体某张解牌」（明牌在手的暴风雪），这条讲「这个职业这个费用段的固定回合」（法师 6 费必防烈焰风暴）。两者互补，都在 Prompt 里，但发现 Prompt 只留姿态（1000 字预算）。
- **测试**：`18i-tactical-posture.js` 九组。写测试时撞到三个既有实现口径，都记在这里免得下轮再踩：① `compactHero` 的 `Number(h.health) || 30` 会把 0 血兜成 30，验「对手已死」只能直接喂快照形态；② `snap.mana.oppMax` 为 0 时下回合法力回落到 `我方 max + 1`，测职业模板要显式设 `oppMax`；③ 常规 Prompt 的 950 字预算很紧，姿态文案每态必须压在 30 字内（初版 60+ 字把 Prompt 顶到 954）。
- **被否**：
  - 加手动切换姿态的按钮——用户明确要求「无手动切换」，且实战中切按钮本身就是分心；
  - 让 7B 自己判断姿态——多一轮推理、多一次请求，且四态判定是纯数值，本地算更稳；
  - 把姿态写进 `tacticalEngine`——那是数值引擎（场攻/斩杀/费用），姿态是「怎么用这些数值」的语义层，混进去会让 `evaluateBoard` 变成什么都管；
  - 两回合叫杀建模对手回血/嘲讽——变成猜，且与「定调不是结论」的定位冲突；
  - 姿态标签用「守势/竞速/节奏」等术语——字长会挤掉横幅里的预警文字，两字最省。

### D46 敌方持续效果进 Prompt：法强 / 奥秘候选 / 光环随从（2026-12-11）

- **问题**：真机对局里对面头上挂着法强徽章和奥秘，教练建议只写「防下回合5费，先站场再变形」。查下来是三处数据缺口叠加：①`parserViews` 汇总法强时只算我方，对手法强从没算过，`compactHero` 还把它丢了；②`snap.opp.secretCount` 有值但 Prompt 一次没用；③敌方场只有身材没有卡面文字，光环随从的持续收益看不见。
- **方案**：新建 `core/oppEffect.js`，`buildOppEffectLine()` 把三类压成一行 `【敌方持续】`，出牌与发现 Prompt 共用。独立成模块而不是塞进 `coachContext` / `aiCoach`，是因为那两个已经 18.0KB / 19.6KB，贴着 20KB 钩子。
- **为什么只做三类**：法强、奥秘、光环是**唯一能在不看回放的前提下从日志稳定拿到**的敌方持续效果。其余（任务进度、地标剩余次数、附魔）要么拿不到、要么会显著拉长 Prompt。
- **光环只认卡面含「光环」**：全量注入敌方随从效果会让 Prompt 爆掉，7B 也读不完；只挑真写了「光环」的，最多 2 个、单条 ≤26 字。代价是漏掉「你的其他随从获得+1/+1」这种不带「光环」二字的光环描述——接受，因为那类多半是随从自身的战吼/亡语，不是持续光环。
- **奥秘红线**：日志对未触发奥秘不吐 `cardId`，只能给候选，**文案固定带「未鉴定」**。一个候选都算不出来时不能沉默，改成「N 个奥秘未鉴定，别当没有」——沉默等于告诉模型对面没奥秘。
- **注入位置踩过的坑**：出牌 Prompt 的压缩阶梯按索引取 `bodyLines[0..3]` 和 `[5]`，直接多插一个数组元素会让索引全错位、压缩路径把【手牌】当【备选】。改成并进 `【敌方场】` 同一元素（`\n` 换行），数组长度不变。
- **测试**：`18j-opp-effect.js` 六组。写测试时发现 `collectAuraMinions` 只读 `m.name`，而原始实体是 `entityName`，直接喂实体列表会全跳过——已加兜底。
- **被否**：
  - 把候选名当结论写（「对面是法术反制」）——日志不给 `cardId`，这是猜；红线是「只能给候选」。
  - 全量注入敌方随从的卡面效果——Prompt 会爆，且 7B 抓不住重点。
  - 塞进 `coachContext`——它 18.0KB，再塞就破线；而且这是「敌方」语义，与「我方人设/语气」不是一类。
  - 只做奥秘、不做另两类——用户明确要求三种都补，且法强/光环是同一类缺口，分开做等于下次再改一遍。

### D47 项目大扫除：过时文档 + 临界文件 + 规矩收拢（2026-12-11）

- **问题**：agent 每次开工要读的东西里有两份是错的——`DESIGN.md` 还停在 D44 之前的圆角 8px/4px 与旧色板（`#1c1f24` / `#22c55e`），甚至写着「禁止装饰性 `border-left`」，而 D45 的姿态标签正在用 `border-left` 分四态；README 的目录结构只列了 17 个 `core` 模块（实际 41 个），且整本手册**没有 AI 教练这一节**。同时 `aiCoach.js` 19,634B、`playAdvisor.js` 19,409B 都贴着 20KB 钩子。
- **方案**：只做减法，不加功能。① 重写 `DESIGN.md` 为 `--sd-*` 契约；② README 目录结构改成「四层一句话 + 指向 `HANDOFF.md` §0」，并补 AI 教练一节；③ 拆 `aiCoach` 的指纹与新牌检测到 `boardSignature.js`；④ 收拢 3 条重复规则；⑤ 实测钩子的拒绝路径。
- **为什么重写 DESIGN 而不是删**：视觉契约本身有价值（「零毛玻璃/零阴影/唯一动画」这些硬约束不写在别处），删了等于让下一个 agent 重新猜。但把实现细节（选择器、具体类名）全部删掉，只留色板字阶与禁止清单，实现指向 `coach-theme.css`——那里是唯一真相。
- **为什么拆 `boardSignature` 而不是 `handFormat`**：指纹与新牌检测是纯计算、零依赖、只有 3 个函数，拆出去不会产生新的跨模块耦合；`formatHandCard` / `buildHandText` 依赖 `cardTextIndex` 与动态状态格式，拆走会把一条调用链拉成两跳。拆完 `aiCoach` 降到 17,450B，留出 2.5KB 余量。
- **为什么保留 re-export**：`aiCoach` 仍是教练模块的公共入口，`coachController` 与两个测试节从它引 `buildBoardSignature` 是合理的；re-export 不是第二份实现，只是转发，不违反单点规矩。等哪天 `coachController` 重构再一并改。
- **规矩收拢的 3 条**：场攻 → `coachContext.boardAttackPotential`（`tacticalPosture` 原来自带一份 `reduce`，风怒剩余次数的算法完全一样）；嘲讽 → `countOppTaunts`（`tacticalPosture` 内联了一份 `filter`）；币识别 → `constants.isCoinCardId`（`countTempMana` 自己写了一遍 `COIN` 正则）。「激活」不是币，仍单独判。
- **钩子实测**：造 22,145B 的 `src/core/__size_probe.js` → `git add` → `node scripts/check-file-size.mjs` 退出码 **1**，报错写明「21.6 KB (~5536 tokens)，请按功能拆分」。此前只验证过 PASS 路径，拒绝路径是空的。探针已清理，未进提交。
- **没动的东西**：`main.js` 99KB / `app.js` 46.7KB / `styles.css` 22KB / `deviationTracker.js` 22KB 是已登记的历史豁免，按 tidy 规矩只列出、不顺手拆。`playAdvisor.js` 19.4KB 未超线，登记到 `HANDOFF.md` §2。
- **被否**：
  - 把 README 的目录结构补全到 41 个模块——那等于再维护一份索引，加一个模块要改两处，必然再次过时；
  - 删掉 `DESIGN.md` 只在 AGENTS.md 留一行——视觉契约内容较多，塞进 AGENTS.md 会把它撑过 100 行；
  - 顺手拆 `main.js`——它是最大债，但涉及 IPC/窗口/冒烟夹具，属独立批次，混进 tidy 会让这次改动没法快速验证；
  - 把 `tacticalPosture.boardAttack` 整个删掉改叫 `boardAttackPotential`——调用点有 3 处，改名收益低于包装一层的成本。

### D48 main.js 减负：冒烟夹具与托盘菜单拆出（2026-12-11）

- **问题**：`main.js` 99,384B（约 24.8K token），是仓库最大单文件债，已登记豁免。里面塞了三类完全不同的东西：应用生命周期与 IPC 编排、托盘菜单与图标、以及**只在 `--smoke-test` 下才跑的 1,100 行冒烟夹具与断言**。后两类占了 52%，却让每次读主进程都要为它们付 token。
- **方案**：① 冒烟整体搬到 `scripts/smoke/`（`index.js` 编排 + `fixtures.js` 夹具数据 + `stepsA/B/C.js` 原三段），`main.js` 按需 require；② `setupTray` 抽到 `src/main/tray.js`。**零业务逻辑改动**，对外行为与既有断言完全一致。
- **为什么冒烟要拆成 4 个文件而不是 1 个**：原 `runSmokeTest` 有 1,100 行，整段搬进单文件必然再破 20KB 钩子。按「编排 / 夹具数据 / 三段断言」切，每段 13~17KB，都在线内，且以后加断言只需动对应 `stepsX`。
- **为什么冒烟不留在主进程用 `if (isSmokeTest)` 分支包**：那样每读主进程都得跳过一大段；拆出去后主进程只留 3 行 require，且 `--smoke-test` 之外的路径根本不加载这些文件。
- **为什么 `tray.js` 用 deps 注入而不是直接 require Electron**：`tray.js` 里 `Menu`/`Tray`/`nativeImage`/`shell` 如果自己 require，就没法在无 Electron 环境（replay 测试）里引用；注入后它跟 `windowManager` 一样是纯参数化模块。`flushTrackerPush` / `loadOnlineData` 同理——它们是 `main.js` 的闭包状态，只能传。
- **踩过的坑**：
  - 切分点差两行（`registerIpcHandlers` 实际收尾在 1384 而非 1385）→ 删多了两个花括号 → `SyntaxError: Unexpected token '}'`。靠 `git checkout` 后逐行确认修回。
  - 冒烟搬走后**连环 6 个 `ReferenceError`**（依次 `fs` / `inspectLogConfig` / `flushTrackerPush` / `screen` / `win` / `pWin` / `completeIdx`）：原代码全靠主进程模块级变量与闭包，搬走后一个都不在。统一改成显式注入（`ctx` 里带 `screen` / `helpers`）或 `ctx.shared` 跨段传递。
- **验收**：`[SMOKE] PASS:` 整行与拆分前**逐字一致**（13 项断言一条没少），`replay:test` 全绿，`check:size` PASS。`main.js` **99,384 → 47,610B（-52%）**。
- **被否**：
  - 顺手把 `main.js` 拆到 20KB 以内——剩下的 47.6KB 是窗口/生命周期/IPC 编排，互相咬得很紧，硬拆会把一条调用链拉成三跳；按「日志监听 / 热键 / 窗口恢复」分批拆更稳，属后续批次。
  - 冒烟夹具改用 JSON 存（`fixtures/*.json`）——夹具里含大量函数与时间线构造，JSON 表达不了，反而要写一层解释器。
  - 把 `stepsA/B/C` 合并成一个 `steps.js`——合并后 44KB，直接破线。
  - 托盘用 `process.platform` 分支各写一份——现有一份已覆盖，加分支只增复杂度。

### D49 main.js 减负第二刀：日志监听 / 全局热键 / 贴牌条落位（2026-12-11）

- **问题**：D48 把 `main.js` 砍到 47.6KB 后，剩下的大块里还混着三件与「主进程编排」无关的事：① `setupLogWatcher` 里写着「哪个文件用 250ms、哪个用 300ms、Decks.log 要从哪个锚点开始读」；② `registerHotkey` 三只热键全inline 在编排里；③ `syncSlotStrip` 把「该贴什么」和「贴到屏幕哪儿」揉成 96 行。这三块都是**有明确输入输出、不依赖 Electron 生命周期**的逻辑，却是最常被改动的地方——每次微调轮询节奏都要翻主进程。
- **方案**：按三条边界各成一块，依赖全显式注入：
  - `src/main/logWatchers.js`（4.2KB）：定位策略（`--watch-file` / 自定义目录 / 盘符枚举）、轮转与截断判定、增量行分发集中一处；`main.js` 只告诉它「用哪个目录」和「轮转后要重算什么」。
  - `src/main/hotkeys.js`（2.9KB）：三只热键逐个注册，`DEFAULT_HOTKEYS` 也搬进来，`unregisterHotkeys` 收 `will-quit`。
  - `src/main/windowRestore.js`（4.8KB）：`createWindowRestore(ctx)` 返回 `resolveSlotStripData` / `syncSlotStrip`，把「该贴什么」与「贴哪儿」一起封起来。
- **为什么不把主窗/记牌窗的 bounds 恢复也搬进 `windowRestore`**：那部分已经在 `windowManager.js`（`clampTrackerBounds` / `clampBounds` / `findDisplayForPoint`），再搬一份就是**同一条规矩两处实现**。`windowRestore` 只接管仍留在 `main.js` 的那一半（贴牌条），模块头注释里写清了这个边界。
- **为什么 `main.js` 还留两行包装**：`resolveSlotStripData` / `syncSlotStrip` 在 `main.js` 内有 10+ 处调用点（`pushStateToRenderer`、`mulligan:start` 的 `stripWillShow` 等）。保留同名包装比逐个改调用点风险小，且包装本身零业务判断。
- **热键隔离为什么要逐个 try/catch**：`globalShortcut.register` 遇到被占用的加速键会抛。原实现就是三只各包一层——**任一只失败不能让其余两只一起死**，这是「各管各的」的全部意义。拆出来时把这段语义写进了注释，免得以后有人「优化」成一个循环。
- **`registerOne` 为什么返回 `Boolean()`**：`register()` 在部分环境返回 `undefined`，直接赋给状态位会让 `state.hotkeyRegistered` 变成 undefined；冒烟里 `? "registered" : "busy-nonfatal"` 结果虽相同，但状态位应当是明确的 true/false。
- **验收**：`main.js` **47,610 → 43,046B**；`[SMOKE] PASS:` 整行仍逐字一致（`hotkey=registered` 不变）；新增 `replay` 第 `20` 节（15.6KB），用桩覆盖三块，其中一条硬断言是**源码里不许出现 `require("electron")`**——这是「无 Electron 环境可安全引用」唯一可自动验证的形式。
- **踩过的坑**：那条硬断言第一版写成「不许出现 `BrowserWindow` 字样」，结果被 `windowRestore.js` 注释里解释边界的一句话误伤。断言收紧成 `new BrowserWindow` / `from "electron"`——**断言要盯代码，不要盯词**。
- **顺手修的**：`check:size --all` 会扫到 `.workbuddy-ai/memory/*.md`（本机 agent 日志，`.gitignore` 已排除、从不入库），日志一长就把钩子顶红。加入 `PREFIX_SKIP`——它与「代码文件体积」这条规矩无关，且 `--all` 与 pre-commit 的口径本来就该一致（后者只看暂存区）。
- **被否**：
  - 把 `setupLocalDataWatcher` 也塞进 `logWatchers`——它监听的是兄弟仓库的 payload 目录、服务的是 `loadOnlineData`，与「日志文件轮转」不是一回事，混进去会让模块名说谎。
  - 三个模块合成一个 `mainHelpers.js`——三块没有任何共享状态，合起来只会变成新的杂物间。
  - 把 `state` 整个换成更细的参数逐项传——调用点太多且 `state` 本来就是主进程的单一事实源，逐项传会让签名膨胀到十几行，反而更难读。
  - `windowRestore` 里缓存上一帧的 `display.bounds`——显示器分辨率/缩放随时可能变，每次重读 `getPrimaryDisplay()` 才是对的（这个调用本身很便宜）。
