"use strict";

const H = require("../helpers");
const { DataClient, assert, compareTimestamps, fs, os, parseMulliganDataJs, path, readLocalPayload, resolveLocalPayload, statLocalPayload } = H;

module.exports = async function () {
  console.log("\n=== 11. 本地兄弟仓库数据源断言 ===");

  // 11A: 解析 window.FIRESTONE_MULLIGAN_DATA —— 必须能扛住卡牌文本里的花括号与转义引号
  const tricky = {
    数据更新时间: "2026-12-04T02:59:59.000Z",
    自动同步时间: "2026-12-04T12:57:04.902Z",
    总对局样本: 1395246,
    卡组列表: [
      {
        卡组代码: "AAA",
        卡组原型: "大厨德",
        卡组原型英文: "chef-druid",
        先后手留牌: { 先手: [{ 牌: "石头护手", 影响: "+3.0" }], 后手: [] },
        备注: "描述里带 {花括号} 和 \"引号\" 也不能截断",
      },
    ],
  };
  const jsText = `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify(tricky)};`;
  const parsed = parseMulliganDataJs(jsText);
  assert.strictEqual(parsed["卡组列表"][0]["卡组原型"], "大厨德");
  assert.strictEqual(parsed["卡组列表"].length, 1, "字符串内的花括号不得提前结束解析");
  assert.throws(() => parseMulliganDataJs("var x = 1;"), /missing FIRESTONE_MULLIGAN_DATA/);

  // 11B: 时间比较 —— 新旧/相等/不可解析
  assert.ok(compareTimestamps("2026-12-08T00:00:00.000Z", "2026-12-04T00:00:00.000Z") > 0);
  assert.ok(compareTimestamps("2026-12-04T00:00:00.000Z", "2026-12-08T00:00:00.000Z") < 0);
  assert.strictEqual(compareTimestamps("2026-12-08T00:00:00.000Z", "2026-12-08T00:00:00.000Z"), 0);
  assert.ok(compareTimestamps("2026-12-08T00:00:00.000Z", null) > 0, "可解析时间应胜过缺失时间");
  assert.ok(compareTimestamps(null, "2026-12-08T00:00:00.000Z") < 0);

  // 11C: 目录探测与读取（临时目录，绝不碰真实兄弟仓库）
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hs-local-src-"));
  const outDir = path.join(tmpRoot, "deploy", "output");
  fs.mkdirSync(outDir, { recursive: true });
  const payloadPath = path.join(outDir, "mulligan_data.js");
  fs.writeFileSync(payloadPath, jsText, "utf8");

  const found = resolveLocalPayload([path.join(tmpRoot, "deploy", "output")]);
  assert.ok(found && found.filePath === payloadPath, "应能在 deploy/output 下找到 mulligan_data.js");
  // 指向 deploy 而不是 deploy/output 时也要能命中
  const foundParent = resolveLocalPayload([path.join(tmpRoot, "deploy")]);
  assert.ok(foundParent && foundParent.filePath === payloadPath, "指向 deploy 目录时应自动下探 output");

  const localRead = readLocalPayload([path.join(tmpRoot, "deploy", "output")]);
  assert.strictEqual(localRead.deckCount, 1);
  assert.strictEqual(localRead.dataUpdatedAt, "2026-12-04T02:59:59.000Z");
  assert.ok(readLocalPayload([path.join(tmpRoot, "nope")]) === null, "目录不存在时必须返回 null 而不是抛错");

  // 文件损坏 → 返回 null（回退远端），不得中断启动
  const brokenDir = path.join(tmpRoot, "broken");
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(path.join(brokenDir, "mulligan_data.js"), "window.FIRESTONE_MULLIGAN_DATA = {坏掉的};", "utf8");
  assert.strictEqual(readLocalPayload([brokenDir]), null, "损坏的本地文件必须静默降级");

  // 11D: 双源选新 —— 本地旧 / 远端新 → 选远端
  const mkRemoteFetch = (payload, { fail = false } = {}) => async (url) => {
    if (fail) throw new Error("network down");
    const body = `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify(payload)};`;
    return {
      ok: true,
      status: 200,
      text: async () => body,
      headers: { get: () => null },
      __url: url,
    };
  };
  const remoteNewer = {
    数据更新时间: "2026-12-08T02:59:59.000Z",
    自动同步时间: "2026-12-08T10:00:00.000Z",
    总对局样本: 999,
    卡组列表: [{ 卡组代码: "REMOTE", 卡组原型英文: "remote-arch" }],
  };
  const clientRemoteWins = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [outDir],
  });
  const rRemote = await clientRemoteWins.loadIndex({ force: true });
  assert.strictEqual(rRemote.source, "remote", "本地较旧时必须选远端");
  assert.strictEqual(rRemote.deckCount, 1);
  assert.strictEqual(clientRemoteWins.decks[0]["卡组代码"], "REMOTE");

  // 11E: 本地新 / 远端旧 → 选本地，且分片全部标记已加载（省掉所有 arch 请求）
  const remoteOlder = { ...remoteNewer, 数据更新时间: "2026-01-01T00:00:00.000Z" };
  const requested = [];
  const clientLocalWins = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: async (url) => {
      requested.push(url);
      return mkRemoteFetch(remoteOlder)(url);
    },
    localSourceDirs: [outDir],
  });
  const rLocal = await clientLocalWins.loadIndex({ force: true });
  assert.strictEqual(rLocal.source, "local", "本地较新时必须选本地");
  assert.strictEqual(rLocal.deckCount, 1);
  assert.strictEqual(rLocal.localFile, payloadPath);
  assert.ok(clientLocalWins.loadedShards.has("chef-druid"), "本地 payload 自带留牌明细，分片应标记为已加载");

  // 本地胜出后，取卡组详情不得再发任何分片请求
  const requestsBefore = requested.length;
  const fullDeck = await clientLocalWins.getDeckFull("AAA");
  assert.ok(fullDeck && fullDeck["先后手留牌"], "本地 payload 应直接提供留牌明细");
  assert.strictEqual(
    requested.length,
    requestsBefore,
    "本地命中后不得再请求 arch 分片"
  );
  assert.ok(
    requested.every((u) => u.includes("mulligan_index.js")),
    "本地命中时只允许请求一次 index（用于比新旧）"
  );

  // 11F: 远端失败 → 回退本地
  const clientOffline = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    retries: 0,
    fetchImpl: mkRemoteFetch(null, { fail: true }),
    localSourceDirs: [outDir],
  });
  const rOffline = await clientOffline.loadIndex({ force: true });
  assert.strictEqual(rOffline.source, "local", "远端不可用时必须回退本地");
  assert.ok(rOffline.remoteError && rOffline.remoteError.includes("network down"));

  // 11G: 无本地源 → 行为与改动前一致（纯远端）
  const clientNoLocal = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [],
  });
  const rNoLocal = await clientNoLocal.loadIndex({ force: true });
  assert.strictEqual(rNoLocal.source, "remote");
  assert.strictEqual(rNoLocal.localFile, null);
  assert.strictEqual(rNoLocal.localError, null, "未配置本地源时不应报告 localError");

  // 11G2: 本地源诊断 —— 「文件不存在」和「文件存在但解析失败」必须给出不同错误码。
  // 两者都回退远端，但修法完全不同：前者是抓取脚本没跑，后者是抓取结果坏了。
  const clientBrokenLocal = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [brokenDir],
  });
  const rBrokenLocal = await clientBrokenLocal.loadIndex({ force: true });
  assert.strictEqual(rBrokenLocal.source, "remote", "本地损坏时必须降级到远端");
  assert.strictEqual(
    rBrokenLocal.localError,
    "local_payload_invalid",
    "文件在但解析失败，必须报 invalid 而不是 not_found"
  );

  const clientMissingLocal = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [path.join(tmpRoot, "nope")],
  });
  const rMissingLocal = await clientMissingLocal.loadIndex({ force: true });
  assert.strictEqual(rMissingLocal.source, "remote");
  assert.strictEqual(
    rMissingLocal.localError,
    "local_payload_not_found",
    "目录不存在必须报 not_found"
  );

  // 11H: 抓取完自动刷新 —— mtime/size 签名必须能反映文件变化
  const sigBefore = statLocalPayload([outDir]).signature;
  const rewritten = { ...tricky, 数据更新时间: "2026-12-09T00:00:00.000Z", 总对局样本: 1 };
  fs.writeFileSync(
    payloadPath,
    `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify(rewritten)};`,
    "utf8"
  );
  // 保证 mtime 真的变化（部分文件系统时间粒度较粗）
  const now = new Date();
  fs.utimesSync(payloadPath, now, new Date(now.getTime() + 2000));
  const sigAfter = statLocalPayload([outDir]).signature;
  assert.notStrictEqual(sigBefore, sigAfter, "文件重写后签名必须变化，否则监听不会触发刷新");

  const reread = readLocalPayload([outDir]);
  assert.strictEqual(reread.dataUpdatedAt, "2026-12-09T00:00:00.000Z", "重读应拿到新内容");
  assert.strictEqual(clientLocalWins.peekLocalSignature(), sigAfter, "peekLocalSignature 应与探测结果一致");

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log(
    "  [PASS] 本地 payload 解析（含花括号/转义） + 时间比较 + 目录探测 + 损坏降级 + 双源选新（本地新/远端新/远端失败） + 本地命中零分片请求 + mtime 签名变更 + 本地源错误码区分（invalid/not_found）"
  );
};
