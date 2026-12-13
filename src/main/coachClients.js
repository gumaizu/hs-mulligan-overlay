"use strict";

/**
 * D83：教练客户端的装配（从 `main.js` 拆出，`main.js` 已顶到体积红线）。
 *
 * 三件事：
 *   ① 启动时加载仓库根目录的 `.env.local`（零依赖、已进 `.gitignore`、只补空缺）；
 *   ② 造本地 7B 客户端（`OllamaClient`）；
 *   ③ 造云端客户端（`GeminiClient`）——密钥无效 / 未配置时它保持空转，
 *      控制器会按 `resolveProviderConfig` 的结果自动走本地。
 */

const path = require("path");
const { OllamaClient } = require("./ollamaClient");
const { GeminiClient } = require("./geminiClient");
const { loadEnvFile } = require("../core/envLocal");
const { resolveProviderConfig } = require("../core/coachProvider");

const ENV_LOCAL_PATH = path.join(__dirname, "..", "..", ".env.local");

/** 只补 `process.env` 的空缺：命令行 / 系统环境变量永远优先；文件缺失静默。 */
function loadLocalEnv(filePath = ENV_LOCAL_PATH) {
  return loadEnvFile(filePath);
}

function createCoachClients({ configStore = null, smokeTest = false, cloudFetch = null } = {}) {
  // smoke 不许真的联网：两条通道共用一个必定失败的 fetch 桩。
  const offlineStub = smokeTest
    ? async () => {
        throw new Error("smoke offline stub");
      }
    : null;
  const cloudFetchImpl = offlineStub || (typeof cloudFetch === "function" ? cloudFetch : null);
  const ollamaClient = new OllamaClient({
    baseUrl: configStore ? configStore.get("aiCoachUrl") : undefined,
    model: configStore ? configStore.get("aiCoachModel") : undefined,
    fetchImpl: offlineStub,
  });
  const provider = resolveProviderConfig(process.env);
  const cloudClient = new GeminiClient({
    apiKey: provider.apiKey,
    model: provider.model,
    timeoutMs: provider.timeoutMs,
    fetchImpl: cloudFetchImpl,
  });
  // D86：后台前瞻必须用独立实例——GeminiClient 是单飞的（每次请求先 cancelInFlight），
  // 共用实例会让「想下一步」把正在飞的出牌请求掐掉。
  const backgroundClient = new GeminiClient({
    apiKey: provider.apiKey,
    model: provider.model,
    timeoutMs: provider.timeoutMs,
    fetchImpl: cloudFetchImpl,
  });
  // 留牌同样必须独立：`mulligan:start` 同一次事件里会立刻 flushTrackerPush，
  // 留牌期的空盘面命中 skip 守门后会 _cancelInFlight，共用主客户端就会把
  // 刚发出的留牌请求掐成 cancelled（实测 27~37ms 全灭）。
  const mulliganClient = new GeminiClient({
    apiKey: provider.apiKey,
    model: provider.model,
    timeoutMs: provider.timeoutMs,
    fetchImpl: cloudFetchImpl,
  });
  return { ollamaClient, cloudClient, backgroundClient, mulliganClient, provider };
}

function shouldWarmupOllama({ ollamaClient = null, cloudClient = null } = {}) {
  if (!ollamaClient) return false;
  if (cloudClient && cloudClient.configured) return false;
  return true;
}

module.exports = {
  ENV_LOCAL_PATH,
  loadLocalEnv,
  createCoachClients,
  shouldWarmupOllama,
};
