# hs-mulligan-overlay

Windows PC 端炉石传说本地对局辅助悬浮窗（Electron + 纯 JS）。

**不读游戏内存、不模拟鼠标点击、不注入进程**——全部能力建立在解析炉石客户端自己写出的文本日志上。除首次拉取卡组数据外零网络请求，纯本地运行。

## 功能总览

### 1. 环境自检与日志接管

- 自动定位 `%LOCALAPPDATA%\Blizzard\Hearthstone\log.config`，**保留原有其他节**、自动备份 `.bak` 后写入 `[Power]` 配置（`LogLevel=1`、`FilePrinting=true`、`Verbose=true`）。
- 四级探测炉石 `Logs/` 目录：自定义路径 → 注册表 `InstallLocation` → 运行中进程路径 → 常见安装目录，并实时增量 tail 最新的 `Power.log`。

### 2. 起手留牌建议

- 仅消费 `GameState.*` 通道（忽略 `PowerTaskList.*` 重复流），提取对手职业、先后手、起手 3–4 张牌的 `cardId`（排除幸运币 `GAME_005`，保留同名重复牌与从左到右位置）。
- 进入选牌阶段自动展开面板，点击「确认换牌」（`SendChoices`）瞬间自动收起为迷你条；酒馆战棋等非标准模式自动忽略。
- **结论只由「先后手留牌」基准决定**，输出 `强留 / 留 / 酌情 / 换 / 必换`，按 pp（百分点）量级估算收益；「对手职业」数据并列显示为参考（例如 `对萨满参考：留 +6.5pp`），**不参与改判**——那一层样本通常只有一两百场，不足以推翻上千场的基准。
- 数据源为 [hs-mulligan.pages.dev](https://hs-mulligan.pages.dev/) 的 `mulligan_index.js`、按原型分片的 `mulligan_arch_<en>.js` 与 `/api/dbf-map.json`（构建 `cardId -> { name, cost }` 反向索引兜底），带 `ETag` 磁盘缓存与 5xx/超时重试。

### 3. 双侧记牌器

- 左右两个独立小窗，分别显示我方剩余牌库与对手已出牌/手牌。
- 状态机防漂移：区分衍生牌（`isCreated`）、起手留牌、幸运币，避免"牌库数量对不上"的常见问题。
- 支持位置锁定（鼠标穿透），位置随窗口拖动自动持久化。

### 4. 对手形态预测与防解牌提醒

- 纯本地启发式：根据对手职业 + 已出牌集合，匹配最可能的卡组原型。
- 跟踪对手解牌与关键牌的剩余数量，递减到零时提醒"该牌已用尽"。
- **群体解牌单独标注**：`src/core/aoeSpec.js` 是 456 张群体效果牌的规格表（范围 / 类型 / 伤害 / 段数 / 触发方式），由 `scripts/gen-aoe-spec.js` 从卡牌文本生成。命中时关键牌多一个琥珀色标签，例如 `群体 5伤`（烈焰风暴）、`全场 消灭`（绝命乱斗）、`随机群 2伤×5`（星界坠雨）、`全场 改属性`（生而平等）、`链式 变量`（多米诺效应）、`群体 复制对撞`（灵魂之镜），让你一眼看出"还剩几张能清场的牌"而不是笼统的"解牌"。
- 判据是卡牌文本而不是站点的 `isDamage` 字段——后者对火球术和烈焰风暴一视同仁，分不出单体还是群体。

### 5. 个人战绩与胜率

- 解析 `PLAYSTATE`（`WON` / `LOST` / `CONCEDED` / `TIED`，含对手反推）与 `GAME_SEED`，对局结束自动记账。
- 迷你条上的战绩胶囊显示今日胜率；「战绩」抽屉内含「胜率概览」（今日/累计/先后手/按卡组/按对手职业）与「最近对局」（支持单条删除，便于清掉测试局）。
- 以 `GAME_SEED` 为指纹去重；启动时回溯到的旧局会被屏蔽，不会重复计数。

### 6. 战术引擎（斩杀与出牌建议）

- **斩杀计算**：求解破嘲讽、圣盾、风怒、突袭、法强直伤与英雄技能的组合，能斩则斩杀方案永远优先。
- **防爆牌预警**：手牌 9/10 张时提示，避免爆牌。
- **每回合常规出牌建议**：无斩杀时给出当回合出牌组合（任务优先、优势换怪、1–3 张牌的费用组合、防滥用跳币、空过兜底），并在迷你条与顶部条展示。

### 7. 回合偏差复盘

- 以「我的一个回合」为对齐单位，比对引擎建议与实际出牌，只统计**客观可判错**的四类决策点：`空过` / `白跳币` / `该换没换` / `漏斩杀`。
- **「回合结束还剩法力」不计偏差**，单独统计为「留手」风格标记，并对比留手对局与不留手对局的胜率——留手是好是坏交给胜负数据判断，而不是交给引擎方案判断。
- **胜率带样本门槛**：两侧各满 5 局才出百分比。不足时显示「样本不足 1/5 · 2/5 局」，而不是把 0% 当结论——3 局全输时两侧都是 0%，那个数字没有信息量。
- 召唤失调（当回合打出且无冲锋/突袭）会豁免所有攻击类判定；空手牌时无可执行动作不算决策。
- **只在赛后复盘**，对局中不弹任何提示，不干扰操作。报告在「战绩」抽屉的「偏差复盘」页签。

### 8. 本地数据源（双源自动选新）

卡组与留牌数据有两个来源，取 `数据更新时间` 较新的一方：

| 来源 | 位置 | 说明 |
|---|---|---|
| 本地 | 兄弟仓库 `hearthstone-firestone-scraper/deploy/output/mulligan_data.js` | 自带每套卡组的留牌明细，命中后**不再请求任何分片** |
| 云端 | `hs-mulligan.pages.dev`（含 ETag 磁盘缓存） | 本地缺失/损坏/较旧时使用 |

- **只读消费**：全程不写入兄弟仓库任何文件。
- **自动刷新**：每 5 秒探测本地文件 mtime+size（纯 stat，不发网络请求），抓取脚本写完后自动重新载入并刷新界面，无需重启。
- **静默降级**：本地目录不存在、文件损坏、字段缺失 → 自动回退云端，不阻断启动。
- 自定义路径：`config.json` 的 `localDataDir` 留空表示自动探测默认兄弟仓库位置。
- 底部状态栏会标出当前数据来源与数据日期，例如 `70 套卡组 · 本地 12-04 · 同步 16:20`。

## 界面与快捷键

| 操作 | 默认键 / 位置 |
|---|---|
| 切换留牌窗展开/收起 | `Alt+M` |
| 切换记牌器显隐 | `Alt+D` |
| 战绩 / 偏差复盘抽屉 | 迷你条 `今日 X胜X负` 胶囊 |
| 完整菜单 | 系统托盘图标右键 |

托盘菜单包含：切换留牌窗、展开选牌面板、收起为迷你条、切换记牌器显隐、显示我方牌库、显示对手记录、锁定记牌器位置（鼠标穿透）、刷新线上留牌数据、打开站点、退出。

悬浮窗为无边框半透明、`screen-saver` 级置顶，用 `showInactive()` 弹出以免抢走炉石焦点；拖拽坐标自动持久化并校验多屏边界。

## 快速开始

```powershell
npm install      # 仅首次
npm start        # 启动悬浮窗
```

首次运行后按界面提示写入 `log.config`，**然后重启炉石传说**，客户端才会开始输出 `Power.log`。

## 测试与验收

```powershell
npm run replay:test   # 离线全量回归，退出码必须为 0
npm run smoke         # Electron 端到端冒烟，必须自动 app.exit(0) 退出
```

> **注意**：若终端里存在 `ELECTRON_RUN_AS_NODE=1`（例如在 Electron 宿主环境内执行），`electron .` 会退化成纯 Node 并报 `app.setPath` undefined。此时用：
> ```powershell
> env -u ELECTRON_RUN_AS_NODE npm run smoke
> ```

两条测试都必须使用临时目录，**不得污染**真实的 `match-history.json`、`deviation-log.jsonl` 与炉石 `log.config`。

### 不开游戏也能看实时弹窗

```powershell
# 终端 1：逐行写入模拟 Power.log（first 先手 / coin 后手）
node scripts/replay.js --stream coin

# 终端 2：用终端 1 打印的临时路径挂载悬浮窗
npx electron . --watch-file "<终端 1 打印的临时 Power.log 路径>"
```

## 数据存储

全部位于 `%APPDATA%\hs-mulligan-overlay\`：

| 文件 | 内容 |
|---|---|
| `config.json` | 窗口坐标、快捷键、记牌器开关与锁定状态、`localDataDir` 等 |
| `match-history.json` | 对局结果级记录（卡组/职业/先后手/胜负/回合数/时长） |
| `deviation-log.jsonl` | 每局逐回合偏差与留手明细，最多保留 500 局 |
| `data-cache/` | 线上卡组数据的 ETag 缓存 |

日志位置：`%LOCALAPPDATA%\Blizzard\Hearthstone\Logs\`。

## 目录结构

```
src/
  core/        纯 Node 业务逻辑，零 Electron 依赖，可离线测试
    powerParser.js       实时解析 Power.log（留牌/盘面/资源/胜负/GAME_SEED）
    deckDetector.js      监听 Decks.log 自动识别卡组
    matcher.js           留牌匹配引擎
    trackerEngine.js     双侧记牌器状态机
    opponentPredictor.js 对手形态预测 + 防解牌提醒
    tacticalEngine.js    斩杀计算 + 出牌建议 + 防爆牌
    matchHistory.js      战绩原子写入、指纹去重、胜率聚合
    deviationTracker.js  回合偏差对齐与复盘统计
    logWatcher.js        日志增量 tail
    logLocator.js        日志目录四级探测
    logConfig.js         log.config 合并写入与备份
    dataClient.js        线上数据拉取、解析与缓存 + 双源选新
    localDataSource.js   兄弟仓库本地 payload 探测、解析与变更签名
    aoeSpec.js           群体清场牌规格表（生成物，勿手改）
    constants.js         站点地址、职业颜色与通用卡牌判定
  main/        Electron 主进程、窗口管理、100ms 节流 IPC
  renderer/    顶部悬浮窗 + 左右双侧记牌窗
scripts/
  replay.js    离线回归 + 实时流模拟
  gen-aoe-spec.js  AOE 规格表生成器（读卡牌文本，产出 src/core/aoeSpec.js）
  fixtures/    脱敏日志夹具
```

## 已知限制

1. **DirectX 独占全屏会遮挡悬浮窗**。请将炉石设为「无边框窗口」（默认）或「窗口模式」。
2. **日志格式依赖**。`Power.log` 的格式随炉石版本变动，大版本更新后可能需要调整解析规则并补夹具。
3. **偏差复盘需要样本量**。十几场以内统计意义有限，结论仅供参考；引擎建议本身也可能错，偏差不等于"你打错了"。

## 开发约束

改动前请先读 `AGENTS.md`，其中定义了不可破坏的架构边界（`src/core/` 禁止引入 Electron 依赖、禁止随意新增独立窗口）与验收红线（先设计后编码、双测试必须通过、新逻辑必须补 `scripts/replay.js` 用例）。本轮进度与待办见 `HANDOFF.md`。
