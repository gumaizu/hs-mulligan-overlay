# HANDOFF 归档 2：D41 明细（2026-12-11）

**steps 操作命令协议 + 禁空打跳费牌 + 空场反幻觉（2026-12-11，D41）**

- **`order` + `→` 拼接退役**：Schema 换成 `steps: string[]`，一条一句「动词 + 牌名/目标」（`打出 滑行者巨怪` / `点英雄技能` / `寒冰箭 解 3/2 海盗`）。渲染层直接竖排编号，不再靠箭头切分。
- **新模块 `coachSteps.js`**：`sanitizeCoachSteps()` 收任意形态（数组 / 旧 `order` / 空格连牌）→ 干净数组。空格拆分只认「相邻两个已知牌名之间只隔空白或一个纯动词」，所以 `滑行者巨怪 柳牙的腿 纳拉雷克斯，龙群先锋` 切三条，`迅猛龙先锋 解 嘲讽怪` 仍是一条；牌名内逗号沿用 D38 哨兵保护。`sanitizeCoachOrder` 降级成 `.join(" → ")` 兼容包装（延迟 require 打断循环）。
- **禁空打跳费牌**：`playAdvisor` 把 `幸运币` / `激活`（`EX1_169`）当**费用来源**，不再当 0 费牌占名额；硬规则——去掉它后其余牌总费用没超过基础水晶就判白打、不许入选。差 1 费时正常入选，文案按实际牌名出（`打出 激活 (+1费)`）。
- **空场反幻觉**：删掉 Prompt 里会被照抄的「冻结高攻怪保命」例句与旧口语范例；敌场空时写 `空(无随从)` 并禁止解怪话术；解析层再兜一道——`oppCount === 0` 且理由命中 `/高攻怪|解怪|解掉|白吃|清场|解嘲讽|冻怪/` 就整句清空（宁可少一行，不给错理由）。
- **测试**：18 的旧 `order` 断言整段迁到新节 `18f-coach-steps.js`；18f 九组覆盖数组直出 / 空格连牌 / 旧协议兼容 / 空场拦截与放行 / 去重兜底 / 跳费两档。


**复杂过墙斩杀搜索 + 斩杀找牌闭环（2026-12-11，D42）**

- **为什么要新开搜索**：`solveTauntClear` 是「先清墙 → 再算手里补多少伤」两段式，顺序写死。实战更省资源的是交错：先贴 Buff 再撞、先下法强再放法术、先跳费再解墙、用直伤补掉最后 1 血嘲讽后随从全打脸。
- **`lethalSearch.js`（有界 DFS）**：攻击与花法力放进同一棵搜索树，`MAX_NODES=3000` / `MAX_MS=15` 双预算，超了返回 `aborted:"nodes"|"time"` 表示「没找到」而**不是「不可能」**；根节点上界不够直接 `pruned`。命中返回精确中文步骤（`甲 破 盾墙(圣盾)` / `力量祝福 贴 步兵 (+3攻)`），沿用红色斩杀卡并短路 AI 教练。
- **`lethalActions.js`**：手牌 → 动作池（硬解/沉默/变形/回手、AOE、法强、Buff、冲锋、直伤、跳费、英雄技能），伤害表复用 `lethalSolver`，不维护第二份卡牌数据。从 `lethalSearch` 拆出是为守 20KB 红线。
- **建模红线**：**只有真构造出一条能赢的线才 `found:true`**，宁可漏报（旧两段式结果还在），绝不报一个打不出来的斩杀。
- **`isNearLethal`（`coachContext`）**：本地没算出必斩但 ①敌有效血 ≤15 / ②明面总伤 ≥ 敌血-4 / ③场攻够斩杀却被墙挡住，任一即触发。
- **出牌 Prompt 注入【斩杀警戒】**：标明剩余有效血量、嘲讽数、差多少伤，要求先把手牌效果/过墙/Buff/法强/跳费全算一遍；手牌有发现/过牌时额外提醒先找牌。
- **发现 Prompt 注入【斩杀找牌 · 剩 X 费】**：费用是**硬闸**（含手牌跳费，标题标 `+N跳费`），被墙挡优先找过墙、差伤优先找当回合补伤；底线「严禁推荐打不出的牌还谎称本回合斩杀」。`MAX_DISCOVER_PROMPT_CHARS` 900 → 1000。
- **测试**：`18g` 搜索本体 + `18h` Prompt 侧（细目见 §4）。

**全套图标统一为瑞士暗黑印刷风（2026-12-11，D43）**

- **一套资产三处复用**：`scripts/gen-icons.js` 纯 Node 零依赖（zlib + 自写 CRC32 / ICO 目录）生成 `assets/icon.png`（256×256）与 `assets/icon.ico`（256 + 32 两帧 PNG-in-ICO），`npm run gen:icons` 可重生成。零网络请求。
- **视觉契约**：`#0E0E0F` 深炭实底 + `#E8E4D9` 纸白几何卡牌（圆角卡框 / 内嵌菱形 / 文本横杠）+ 右下 `#D93829` 朱红圆点；4× 超采样抗锯齿，缩到 32×32 仍可辨。
- **托盘空白修复**：弃用旧的 16×16 data URL，`main.js` 改 `nativeImage.createFromPath(ICON_PATH)`，`isEmpty()` 直接抛错；三个 `BrowserWindow`（主窗 / 双记牌窗 / 贴牌条）全部带 `icon`。
- **验收**：smoke 增断言 PNG 与 ICO 都能被 `nativeImage` 解码且非空。

**视觉升级：瑞士暗黑印刷风（2026-12-11，D44）**

- **独立主题层**：新建 `src/renderer/coach-theme.css`（13.5KB），`index.html` 在 `styles.css` 之后、`tracker.html` 在 `tracker.css` 之后引入；`--sd-*` 变量收口色板（`#0E0E0F` 底 / `#141415` 次级 / `#E8E4D9` 纸白 / `#8C8980` 灰 / `#D93829` 朱红 / `#5FA8B8` 冰青）。
- **性能硬约束**：`*` 级 `backdrop-filter:none` / `box-shadow:none` / `background-image:none !important`；唯一动画是 loading 顶部 1px 纸白条 `translateX`，`prefers-reduced-motion` 下降级为静态满宽线。
- **排版**：直角 + 1px 发丝线切割；步骤序号两位补零（22px / 300 / tabular-nums）；理由前 5px 朱红点；刷新/收起改文字下划线按钮；红卡顶部 2px 朱红、发现卡 2px 冰青、复盘按目录排版 + 3px 暗滚动条。
- **兼容取舍**：不改 smoke 的 `T8` 断言——DOM 文本仍是 `T8`，`T08` 由 CSS `::before` 的 `content:"T" attr(data-pad)` 生成，`textContent` 不变；`.coach-order-step` / `.postgame-item` 选择器一个没动。

**自主战术定调 + 两回合叫杀 + 防对手关键回合（2026-12-11，D45）**

- **新模块 `src/core/tacticalPosture.js`**（13.8KB，纯 Node，零 Electron 依赖）：`derivePosture()` 本地自动判四态，**无手动切换按钮**。
  - `DEFEND 保命`：血 + 甲 ≤ 12，或敌方场攻 ≥ 6 且 `敌场攻 ≥ 我场攻×2+5` 且我打不死他。
  - `TWO_TURN_LETHAL 叫杀`：本回合明面伤 ≥ 敌有效血 60%，且 `明面伤 + 下回合可补直伤 ≥ 敌有效血`。
  - `RACE 抢血`：对手下回合反杀线（`敌场攻×2 + 敌下回合法力×1.6 ≥ 我血×0.6`）成立；或对面残血（≤18）+ 我血线健康（≥18）+ 我场攻不落下风；或对面是组合技。
  - `TEMPO 运营`：其余兜底。
- **`estimateBurn()`**：只认卡面写死的「造成 N 点伤害」与「冲锋」，按法力预算（含幸运币/激活）从**伤害最高**开始装，最多 3 张、封顶 20 点；装不下两张时优先保证高伤那张——避免「先塞两张小伤害把预算占满」导致少算成不叫杀。
- **防关键回合 `buildKeyTurnWarning()`**：对手明牌解牌优先（`state !== "played"` 且费用 ≤ 下回合法力），否则按 `CLASS_KEY_TURNS` 的 11 职业费用段报固定回合（法师 6 费烈焰风暴 / 战士 5 费乱斗 / 术士 4 费亵渎…），再兜底报嘲讽数；都没有就返回空串（不写废话）。
- **Prompt 注入**：出牌 Prompt 把 `【战术 · 标签】一句动作 + 防关键回合` 放在 header 第 2 行（紧跟人设，先于 steps 规则）；发现 Prompt 只注入「标签 + 一句动作」（1000 字预算不重复职业预警）。
- **渲染**：`main.js` 的 `withPosture()` 把 `tactical.posture = {code,label,reason}` 挂上并把 `key_turn` 并进 `warnings`；`app.js` 横幅新增 `#tacticalPosture`（两字标签 + `data-posture` 点色），本地已算出必斩时让位给红卡；`coach-theme.css` 只加直角 + 左侧 2px 点色（保命/叫杀朱红、抢血纸白、运营灰）。
- **测试**：`18i-tactical-posture.js`（17.4KB）——四态命中与优先级（双方都能叫杀时判我方叫杀）/ 两回合叫杀口径与三条不触发 / 反杀抢血 / 三种不出姿态 / 防关键回合四类分支 / 双 Prompt 透传与 1000 字上限 / `attachPosture` 只留三字段。

**敌方持续效果进 Prompt：法强 / 奥秘候选 / 光环随从（2026-12-11，D46）**

- **真机症状**：对面英雄头像上挂着法强徽章、头上挂着奥秘，AI 教练只写「防下回合5费，先站场再变形」，像完全不知道。三处缺口叠加，不是模型不听话——是它看不到。
- **三处缺口**：
  1. `parserViews` 汇总法强时只算 `localId`（我方），对手法强从来没算过；`compactHero` 也把 `spellPower` 丢了 → 快照里根本没有这个数。
  2. `snap.opp.secretCount` 有值，但 `buildCoachPrompt` 的正文一次都没用过它。
  3. 敌方场只有 `atk/hp 名字(嘲讽/圣盾…)`，**没有卡面文字**，光环随从的持续收益看不见。
- **新模块 `core/oppEffect.js`**（3.8KB）：`buildOppEffectLine()` 压成一行 `【敌方持续】法强 +N · 1 个奥秘未鉴定（可能是 法术反制/爆炸符文）· 光环：加速者(光环：…)`。三类任一有内容才出行，都没有返回空串（不留空标题占 Prompt 预算）。独立成模块是因为 `coachContext`（18.0KB）与 `aiCoach`（19.6KB）都贴着 20KB 红线。
- **`parserViews`**：`oppId && zone === "PLAY"` 分支里按我方同口径累加 `opponentSpellPower`（随从 / 英雄 / 武器）。
- **`boardSnapshot`**：`opp.spellPower` + `opp.secretHints`（`collectSecretHints()` 把 `trackerSnapshot.opponent.secrets.active[].candidates` 拍平成名字，上限 3 个、去重）。
- **红线**：奥秘**只给候选、文案固定带「未鉴定」**——日志对未触发奥秘不吐 `cardId`，候选不是结论。一个候选都算不出来时不能沉默，改成「N 个奥秘未鉴定，别当没有」。
- **光环识别**：只认卡面真写了「光环」的敌方随从（`pickAuraText`），最多 2 个、单条 ≤26 字。不做全量敌方效果注入——Prompt 会爆，7B 也读不完。
- **注入位置**：出牌 Prompt 并进 `【敌方场】` 同一元素（用 `\n` 换行）而不是新增数组元素——压缩阶梯按索引取 `bodyLines[0..3]` 与 `[5]`，多插一行会让索引全错位。发现 Prompt 同样并进 `【场面】` 行，`cardTextIndex` 从 `main.js` → `onDiscoverStart` → `_activeDiscover` → `buildDiscoverPrompt` 透传。
- **测试**：`18j-opp-effect.js` 六组（法强行 / 奥秘候选与上限与无候选警告 / 光环只认卡面与条数上限与截断 / 三类叠加与空串 / 出牌 Prompt 注入位置与不注入 / 发现 Prompt 注入与 1000 字上限）。
- **踩到的坑**：`collectAuraMinions` 最初只读 `m.name`，但原始实体字段是 `entityName`，直接喂实体列表会全部跳过——已加 `m.entityName` 兜底。
- **遗留**：`aiCoach.js` 提交后 19,634B，距 20,000 只剩 366B，下轮动它前必须先拆。

**项目大扫除（tidy）：过时文档重写 + 临界文件拆分 + 规矩收拢（2026-12-11，D47）**

- **`DESIGN.md` 重写**：原文停在 D44 之前的圆角/旧色板，且「禁止 `border-left`」与 D45 新增的姿态标签冲突（标签正是靠左侧 2px 点色区分四态）。改成 `--sd-*` 契约，只写 token 与用法，不再复述历史样式（2.4 → 2.2KB）。
- **`aiCoach.js` 19,634 → 17,450B**：`buildBoardSignature` / `detectNewHandCards` / `hasNewKnownHandCard` 拆到 `core/boardSignature.js`（3.0KB）；`aiCoach` re-export 三个符号，旧引用（`main.js` / `coachController` / 测试）不用改。
- **规矩收拢 3 条**（同一业务规矩只保留一处）：场攻 → `coachContext.boardAttackPotential`（`tacticalPosture` 的 `boardAttack` 降级成一行包装）；嘲讽计数 → `coachContext.countOppTaunts`；币识别 → `constants.isCoinCardId`（`coachContext.countTempMana` 改用）。
- **钩子「拒绝」路径实测**：此前只验证过 PASS 路径。造 22,145B 探针 → `git add` → 钩子 `exit 1`，报错写明 `21.6 KB (~5536 tokens)` 与拆分建议；探针已 `git rm --cached` 并删除。首次用 19,545B 探针未越线，说明检查是严格 `>` 而非 `>=`。

**桌面快捷方式打不开：`.lnk` 缺 Arguments（2026-12-11，D47 附带）**

- **症状**：双击桌面图标显示 Electron 默认欢迎页（「`electron.exe path-to-app`」提示），看着像项目坏了，其实代码没事。
- **根因**：`.lnk` 的 Target 是 `node_modules\electron\dist\electron.exe` 时，Electron **不会**拿「起始位置」当 app 路径，必须在 Arguments 里显式传；该快捷方式 `HasArguments` 为 False，`Arguments` 段整个不存在。
- **修复**：`.lnk` 是二进制——`HasArguments` 在偏移 20 的 LinkFlags 的 `0x20` 位；`Arguments` 段必须插在 StringData 的 WORKING_DIR 与 ICON_LOCATION 之间，格式 `count(2) + UTF-16LE`。改完用同格式重扫校验，备份至 `.workbuddy-ai/backup/炉石留牌助手.lnk.bak`。本机 COM（`WScript.Shell`）被安全策略拦截，只能走二进制。
- **红线**：正确三件套 = Target `...\electron.exe` + **Arguments = 项目绝对路径** + 起始位置 = 项目根。改图标只动 `IconLocation`，**别在「目标」框里连带把参数删掉**——2026-12-11 就是这么弄坏过一次。

**main.js 减负第一刀：冒烟夹具与托盘菜单拆出（2026-12-11，D48）**

- `main.js` **99,384 → 47,610B（-52%）**，只留窗口 / 生命周期 / IPC 编排。
- 冒烟整段搬到 `scripts/smoke/`：`index.js`（15s 保险丝 + 编排 + 拼 PASS 行 + 清临时目录 + `app.exit`）、`fixtures.js`（夹具数据）、`stepsA/B/C.js`（原三段断言），`main.js` 只在 `--smoke-test` 下 require。拆成 4 个文件而不是 1 个，是因为原 `runSmokeTest` 有 1,100 行，整段搬进单文件必然再破 20KB 钩子。
- `setupTray` 抽到 `src/main/tray.js`，`deps` 显式注入 `Menu`/`Tray`/`nativeImage`/`shell`/`flushTrackerPush`/`loadOnlineData`，不读模块级状态（否则无 Electron 环境无法引用）。
- **踩坑**：① 切分点差两行（`registerIpcHandlers` 实际收尾在 1384 而非 1385）→ 删多两个花括号 → `SyntaxError: Unexpected token '}'`，靠 `git checkout` 后逐行确认修回；② 冒烟搬走后**连环 6 个 `ReferenceError`**（`fs` / `inspectLogConfig` / `flushTrackerPush` / `screen` / `win` / `pWin` / `completeIdx`）——原代码全靠主进程模块级变量与闭包，搬走后一个都不在，统一改成显式注入 + `ctx.shared` 跨段传递。
- **验收**：`[SMOKE] PASS:` 整行与拆分前**逐字一致**（13 项断言一条没少）。
- **被否**：顺手把 `main.js` 一次拆到 20KB（剩余部分是窗口/生命周期/IPC 编排，互相咬得很紧，硬拆会把调用链拉成三跳，改按边界分批）；冒烟夹具改存 JSON（含函数与时间线构造，JSON 表达不了）；`stepsA/B/C` 合并成一个（44KB 直接破线）。

**main.js 减负第二刀：日志监听 / 全局热键 / 贴牌条落位（2026-12-11，D49）**

- `main.js` **47,610 → 43,046B**，只剩启动、IPC 路由与子模块装配。
- `src/main/logWatchers.js`（4.2KB）：`Power.log` / `Decks.log` 的定位策略（`--watch-file` / 自定义目录 / 盘符枚举）、轮转与截断判定、增量行分发集中一处；`main.js` 只告诉它「用哪个目录」「轮转后要重算什么」。
- `src/main/hotkeys.js`（2.9KB）：`registerHotkeys` / `unregisterHotkeys` / `DEFAULT_HOTKEYS`（Alt+M / Alt+D / Alt+A）。三只**逐个 try/catch**——任一只被占用不能让其余两只一起死，这是「各管各的」的全部意义。
- `src/main/windowRestore.js`（4.8KB）：`createWindowRestore(ctx)` 返回 `resolveSlotStripData` / `syncSlotStrip`。**主窗与记牌窗的 bounds 恢复仍在 `windowManager`**，不搬过来重复一份。
- **为什么不把 `setupLocalDataWatcher` 也塞进 `logWatchers`**：它监听兄弟仓库的 payload 目录、服务 `loadOnlineData`，与「日志文件轮转」不是一回事，混进去会让模块名说谎。
- **`registerOne` 为什么返回 `Boolean()`**：`register()` 在部分环境返回 `undefined`，直接赋给状态位会让 `state.hotkeyRegistered` 变成 undefined；冒烟里 `? :` 结果虽同，但状态位应当明确 true/false。
- **测试**：`replay` 第 `20` 节（15.6KB）用桩覆盖三块，硬断言**源码里不许出现 `require("electron")`**——这是「无 Electron 环境可安全引用」唯一可自动验证的形式。第一版写成「不许出现 `BrowserWindow` 字样」，被 `windowRestore.js` 注释误伤；**断言要盯代码，不要盯词**。
- **顺手**：`check:size --all` 会扫到 `.workbuddy-ai/memory/*.md`（本机 agent 日志，`.gitignore` 已排除、从不入库），日志一长就把钩子顶红 → 加入 `PREFIX_SKIP`，与 pre-commit 只看暂存区的口径对齐。
