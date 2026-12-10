# 记牌器功能决策记录

范围：`hs-mulligan-overlay` 双侧记牌窗（`src/core/trackerEngine.js` + `src/renderer/tracker.js`）。只记「会改变方向」的取舍，被否选项一并留档。

> **D1–D23 已归档** → [`decisions-tracker-archive.md`](./decisions-tracker-archive.md)（方向 / 形态 / 表达 / 概率与手牌趋势，均已落地）；**D24–D32 已归档** → [`decisions-tracker-archive-2.md`](./decisions-tracker-archive-2.md)。**D33–D38 已归档** → [`decisions-tracker-archive-3.md`](./decisions-tracker-archive-3.md)；**D39–D41 已归档** → [`decisions-tracker-archive-4.md`](./decisions-tracker-archive-4.md)。本文保留 D42–D44。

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

### D42 复杂过墙斩杀搜索 + 特效/发现牌斩杀找牌闭环（2026-12-11）

- **问题**：`lethalSolver.solveTauntClear` 是两段式——先把墙全清掉，再算手里还能补多少伤，**顺序写死**。真实对局里更省资源的打法恰恰是交错：先贴 Buff 再撞、先下法强再放法术、先跳费再解墙、用直伤补掉最后 1 血嘲讽后随从全打脸。两段式一律算不出来，红卡就漏报。
- **方案**：新开 `src/core/lethalSearch.js`，把「攻击」和「花法力」放进**同一棵搜索树**做有界 DFS。手牌→动作池的建模单独放 `src/core/lethalActions.js`（硬解/沉默/变形/回手、AOE、法强、Buff、冲锋、直伤、跳费、英雄技能），伤害表直接复用 `lethalSolver`，不维护第二份卡牌数据。
- **预算**：`MAX_NODES = 3000` / `MAX_MS = 15`。超预算返回 `aborted: "nodes" | "time"`，语义是**「没找到」而不是「不可能」**——这条区分必须保住，否则「搜索没跑完」会被下游当成「这局斩不掉」。
- **剪枝**：`upperBound(state) < oppHp` 立刻剪。上界要把法强算进去（分两段：先累加手里所有法强，再乘上还没打的直伤张数），否则「先下法强才够斩」的局面在根节点就被误剪——这是实现期真踩到的坑。
- **建模细节**：圣盾嘲讽要**先破盾再算血**（描述写「破」不是「撞」），复生嘲讽要**连杀两次**，AOE 只按「打到敌方嘲讽」算（折算打脸会凭空造出斩杀），跳费牌识别复用 `constants.isCoinCardId`。
- **`isNearLethal`**（`coachContext`）：本地没算出必斩但 ①敌有效血（血+甲）≤ 15 / ②明面总伤 ≥ 敌血 - 4 / ③场攻够斩杀却被嘲讽挡住，任一即触发。`hasLethal` 为真时不进这条线——那是红卡短路的活。
- **出牌 Prompt【斩杀警戒】**：标明剩余有效血量、嘲讽数、差多少伤，要求先把手牌效果/过墙/Buff/法强/跳费全算一遍；手牌里有发现/过牌时额外提醒先找牌（7B 最容易漏的一步）。
- **发现 Prompt【斩杀找牌 · 剩 X 费】**：费用是**硬闸**（`mana + tempMana`，标题标 `+N跳费`），被墙挡优先找过墙、差伤优先找当回合补伤；底线「严禁推荐打不出的牌还谎称本回合斩杀；三张都跟斩杀无关就照常按质量选」。`MAX_DISCOVER_PROMPT_CHARS` 900 → **1000**。
- **测试**：`18g-lethal-search.js`（搜索本体：破盾文案 / 复生补刀 / 随从不够不报斩 / 法强·Buff·跳费顺序斩杀 / 用不上跳费牌就不许塞 / 节点与时间预算 `aborted` / 根节点剪枝 / 战术引擎接入）+ `18h-lethal-watch.js`（`isNearLethal` 三类触发与三种不触发 / 警戒文案含甲与墙数 / 出牌 Prompt 注入与远离时不注入 / 发现 Prompt 的 `+N跳费` 与 `≤N 费` 硬闸）。原计划单节，写到 20.5KB 破线，按 `18b/18c/18d` 惯例拆两节。
- **被否**：
  - 在 `solveTauntClear` 里加「先 Buff 再清墙」的特例分支——特例会越长越多，本质是顺序问题，得让搜索自己找顺序；
  - 无界 DFS / 让 AI 直接算斩杀——前者会卡住 100ms 推送，后者 7B 算数本来就不可靠，还多一次网络请求；
  - 用「上界够斩」直接判斩杀——红卡玩家会照着打，错一次就废掉教练可信度，必须真构造出可行线；
  - AOE 折算成打脸伤害——会把「扫场」误算成「打脸」，凭空造出斩杀；
  - 斩杀警戒也用 `hasLethal` 一个字段表达——「已确定能斩」和「可能够得着」混在一起，渲染层就没法区分红卡和提醒。

### D43 全套图标统一为瑞士暗黑印刷风（2026-12-11）

- **问题**：托盘原先是代码里的 16×16 data URL，部分 Windows 托盘会渲染成空白；窗口和任务栏用 Electron 默认图标；桌面快捷方式另有一套。三处视觉不一致，且托盘空白是可见故障。
- **方案**：先定一套视觉契约，再让三处共用同一份资产——`#0E0E0F` 深炭实底（深浅背景都高对比）+ `#E8E4D9` 纸白几何卡牌（圆角卡框 / 内嵌菱形 / 文本横杠）+ 右下 `#D93829` 朱红圆点。不用渐变、不用描边、不用拟物。
- **为什么自己写 PNG/ICO 编码器**：`scripts/gen-icons.js` 零依赖（只用 Node 自带 `zlib`），CRC32 表和 ICO 目录自己拼。项目红线是零新增依赖、零额外网络请求，引一个图像库只为了画几个矩形不值得。4× 超采样保证 32×32 下边缘不糊。
- **输出**：`assets/icon.png`（256×256，RGBA PNG）+ `assets/icon.ico`（标准 ICO，256 与 32 两帧 PNG-in-ICO）。ICO 里 256 按规范写成宽高字节 0。`npm run gen:icons` 可重生成，改视觉只改这一处。
- **托盘**：`nativeImage.createFromDataURL` → `createFromPath(ICON_PATH)`，`isEmpty()` 直接抛错而不是静默挂一个空图标。三个 `BrowserWindow`（主窗 / 双记牌窗 / 贴牌条）统一带 `icon: ICON_PATH`。
- **桌面快捷方式**：仓库原本没有创建 `.lnk` 的脚本，`package.json` 也没有打包图标配置，所以「改脚本里的 IconLocation」这条无对象可改；若日后引入打包配置，icon 一律指 `assets/icon.ico`。本机安全策略拦截了 COM 实例化，未能直接改写现有 `炉石留牌助手.lnk`，命令留在 `HANDOFF.md` §5 手动执行。
- **验收**：smoke 增断言两个文件都存在且 `nativeImage.createFromPath(...).isEmpty()` 为 false（托盘空白回归）；replay / check:size 同时跑绿。
- **被否**：
  - 继续用 data URL——部分 Windows 托盘渲染空白，且 16×16 放大到任务栏糊成一团；
  - 用 AI 生成图——图标是纯几何，需要像素级 determinism 和可复现脚本，AI 出图无法保证三处一致；
  - 引入 `pngjs` / `sharp` 之类的依赖——违反零依赖红线，且为几个矩形拉一整套原生依赖不划算；
  - ICO 里只放一张 256 帧——小图标缩放质量差，必须带 32×32 帧。

### D44 视觉升级：瑞士暗黑印刷风（2026-12-11）

- **问题**：现有教练卡是圆角 + 半透明底 + 彩色胶囊 + flash 动画，四态靠整块背景色区分；和 D43 的图标语言脱节，也有毛玻璃/渐变抢显存的顾虑。
- **方案**：独立 `src/renderer/coach-theme.css`（13.5KB，未膨胀已豁免的 `styles.css`），在 `index.html` 的 `styles.css` 之后、`tracker.html` 的 `tracker.css` 之后引入。用 `--sd-*` 变量把色板字阶收在一处；布局改用直角 + 1px 发丝线切割，去掉卡片阴影与整块彩底。
- **性能硬约束**：`* { backdrop-filter:none; box-shadow:none; background-image:none !important }`，覆盖旧样式里漏下的毛玻璃与两处渐变。唯一动画是 loading 顶部 1px 纸白条的 `transform: translateX`，`prefers-reduced-motion` 下退成静态满宽线；没有呼吸/闪烁循环。
- **排版层级**：`#0E0E0F` 底 / `#141415` 次级 / `#E8E4D9` 纸白正文 / `#8C8980` 辅助；步骤序号两位补零、22px / 300 / `tabular-nums` 居左，右侧紧跟紧凑命令，步骤间只留 1px 线；理由前 5px 朱红点，不套胶囊；刷新/收起改文字按钮 + hover 1px 下划线。
- **四态**：常规全灰，只留理由前的朱红点；必斩顶部 2px `#D93829` + 标题与序号切红；发现顶部 2px `#5FA8B8` + 直角细线标签；复盘按目录排版，左侧等宽 `T08`，`max-height:136px` + 3px 暗滚动条。
- **兼容取舍**：smoke 断言复盘卡文本含 `T8`，而视觉要求 `T08`。**不改测试**——DOM 文本保留 `T8`，补零用 CSS `content:"T" attr(data-pad)` 的 `::before` 生成；`textContent` 不变，屏幕上是 `T08`。同理步骤序号只改字符串（`1.` → `01`），`.coach-order-step` / `.postgame-item` 等选择器一个没动。
- **被否**：
  - 直接改 `styles.css` / `tracker.css`——前者 22KB 已是豁免文件，继续膨胀只会加深体积债；
  - 用 `backdrop-filter: blur()` 做层级——抢显存，和零额外资源占用的目标冲突；
  - 引入外部字体或图标字体——违反零外部请求，且中文字形回退仍要看系统；
  - 把 smoke 的 `T8` 断言改成 `T08`——那是用改测试换通过，不是兼容。
