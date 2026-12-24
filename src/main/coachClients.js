"use strict";

/**
 * D83：教练客户端的装配（从 `main.js` 拆出，`main.js` 已顶到体积红线）。
 *
 * 两件事（`.env.local` 由 `packagedEnv` 在更早的启动阶段读入）：
 *   ① 造本地 7B 客户端（`OllamaClient`）；
 *   ② 造云端客户端（`GeminiClient`）——密钥无效 / 未配置时它保持空转，
 *      控制器会按 `resolveProviderConfig` 的结果自动走本地。
 */

const { OllamaClient } = require("./ollamaClient");
const { GeminiClient } = require("./geminiClient");
const { resolveProviderConfig } = require("../core/coachProvider");

function createCoachClients({ configStore = null, smokeTest = false, cloudFetch = null } = {}) {
  // smoke 不许真的联网：两条通道共用一个必定失败的 fetch 桩。
  const offlineStub = smokeTest
    ? async () => {
        throw new Error("smoke offline stub");
      }
    : null;
  const cloudFetchImpl = offlineStub || (typeof cloudFetch === "function" ? cloudFetch : null);
  const provider = resolveProviderConfig(process.env);
  // 基础版：不仅云端 Key 为空，本地 7B 通道也不碰（快速失败交给本地硬算，不出现「连接 Ollama 失败」）。
  const basicLocalOnly = provider.reason === "edition_basic";
  const localFetchImpl =
    offlineStub ||
    (basicLocalOnly
      ? async () => {
          throw new Error("edition_basic: local only");
        }
      : null);
  const ollamaClient = new OllamaClient({
    baseUrl: configStore ? configStore.get("aiCoachUrl") : undefined,
    model: configStore ? configStore.get("aiCoachModel") : undefined,
    fetchImpl: localFetchImpl,
  });
  const cloudClient = new GeminiClient({
    apiKey: provider.apiKey,
    model: provider.model,
    timeoutMs: provider.timeoutMs,
    url: provider.url,
    fetchImpl: cloudFetchImpl,
  });
  // D86：后台前瞻必须用独立实例——GeminiClient 是单飞的（每次请求先 cancelInFlight），
  // 共用实例会让「想下一步」把正在飞的出牌请求掐掉。
  const backgroundClient = new GeminiClient({
    apiKey: provider.apiKey,
    model: provider.model,
    timeoutMs: provider.timeoutMs,
    url: provider.url,
    fetchImpl: cloudFetchImpl,
  });
  // 留牌同样必须独立：`mulligan:start` 同一次事件里会立刻 flushTrackerPush，
  // 留牌期的空盘面命中 skip 守门后会 _cancelInFlight，共用主客户端就会把
  // 刚发出的留牌请求掐成 cancelled（实测 27~37ms 全灭）。
  const mulliganClient = new GeminiClient({
    apiKey: provider.apiKey,
    model: provider.model,
    timeoutMs: provider.timeoutMs,
    url: provider.url,
    fetchImpl: cloudFetchImpl,
  });
  return { ollamaClient, cloudClient, backgroundClient, mulliganClient, provider };
}

function shouldWarmupOllama() {
  // 已停用本地 Ollama 预热（断电不拆线，保留导出与 ollamaClient.js 兼容老单测）。
  return false;
}

module.exports = {
  createCoachClients,
  shouldWarmupOllama,
};
