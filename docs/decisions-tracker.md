# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)；**D42–D44 已归档** → [`decisions-tracker-archive-5.md`](./decisions-tracker-archive-5.md)。本文保留 D45 及以后。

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

### D39 黑暗帝国「拼装」随从解析与 Prompt 注入（已归档）

三 tag 互为兜底（`ASSEMBLED_MINION` / `CRAFTABLE_SECOND_HALF_DBID` 优先 / `4973`）→ 快照挂 `assembled` → `[拼装:组件名/效果]`，查不到降级 `[拼装]` 绝不塞牌号。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D40 局后关键分歧回合复盘（已归档）

局中轻量记录 → 四类分歧判定 → 3 条上限筛选 → 单次 18000ms 请求 → 本地兜底，**不进任何统计口径**。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

### D41 steps 操作命令协议 + 禁空打跳费牌 + 空场反幻觉（已归档）

`steps: string[]` 替代 `→` 拼接 / `coachSteps` 收任意形态 / 幸运币与激活改当费用来源且禁止白打 / 空场写「空(无随从)」并两道拦截解怪话术。全文见 [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。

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
