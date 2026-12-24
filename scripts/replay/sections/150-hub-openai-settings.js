"use strict";

const fs = require("fs"), os = require("os"), path = require("path");
const { assert } = require("../helpers");
const { registerHubIpc, buildHubStatus } = require("../../../src/main/hubIpc");
const ok = (c, m) => assert(c, m);
const ENV_KEYS = ["HS_EDITION", "COACH_PROVIDER", "COACH_BASE_URL", "COACH_MODEL", "COACH_API_KEY", "GEMINI_API_KEY"];

module.exports = async function testHubOpenAiSettings() {
	console.log("\n=== 150. 圣光罗盘 Hub 设置页 OpenAI 兼容端点断言 ===");
	const saved = {};
	for (const k of ENV_KEYS) {
		if (Object.prototype.hasOwnProperty.call(process.env, k)) saved[k] = process.env[k];
		delete process.env[k];
	}
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc150-"));
	try {
		const env = path.join(tmp, ".env.local");
		fs.writeFileSync(env, "FOO=bar\n", "utf8");
		const h = {}, c = { sync: 0 };
		const state = { cloudClient: { configured: true, model: "m" }, coachController: { syncConfig: () => { c.sync += 1; } } };
		registerHubIpc({ ipcMain: { handle: (ch, fn) => { h[ch] = fn; } }, state, envFilePath: env, repoEnvPath: path.join(tmp, "repo-missing.env") });
		const save = h["hub:save-api-key"];

		// a) 字符串入参向后兼容
		const a = save(null, "AIzaSyTestKey1234");
		let txt = fs.readFileSync(env, "utf8");
		ok(a.ok && a.configured && a.masked === "AIza...1234" && c.sync === 1, "a string compat");
		ok(txt.includes("FOO=bar") && txt.includes("COACH_PROVIDER=gemini") && txt.includes("GEMINI_API_KEY=AIzaSyTestKey1234"), "a env file");
		ok(process.env.COACH_PROVIDER === "gemini" && process.env.GEMINI_API_KEY === "AIzaSyTestKey1234", "a process.env");

		// b) 对象入参保存 OpenAI / DeepSeek 配置
		const b = save(null, { provider: "openai", baseUrl: "https://api.deepseek.com/v1/", apiKey: "sk-test-deepseek-1234567890", model: "deepseek-chat" });
		txt = fs.readFileSync(env, "utf8");
		ok(b.ok && b.configured && b.masked === "sk-t...7890" && c.sync === 2, "b openai saved");
		ok(txt.includes("COACH_PROVIDER=openai") && txt.includes("COACH_BASE_URL=https://api.deepseek.com/v1/chat/completions") && txt.includes("COACH_MODEL=deepseek-chat") && txt.includes("COACH_API_KEY=sk-test-deepseek-1234567890"), "b env file");
		ok(process.env.COACH_PROVIDER === "openai" && process.env.COACH_BASE_URL === "https://api.deepseek.com/v1/chat/completions" && process.env.COACH_MODEL === "deepseek-chat" && process.env.COACH_API_KEY === "sk-test-deepseek-1234567890", "b process.env");

		// c) 非法 baseUrl 拒绝写入
		const before = txt;
		const cc = save(null, { provider: "openai", baseUrl: "ftp://bad", apiKey: "sk-another-1234567890", model: "x" });
		ok(cc.ok === false && cc.configured === false && cc.masked === "" && cc.message.includes("端点 URL 非法"), "c reject invalid url");
		ok(fs.readFileSync(env, "utf8") === before && c.sync === 2, "c no write/no sync");

		// e) buildHubStatus 回传 provider / baseUrl / masked
		const none1 = path.join(tmp, "none.env"), none2 = path.join(tmp, "none2.env");
		const st = buildHubStatus({ cloudClient: { configured: false } }, { env: { COACH_PROVIDER: "openai", COACH_BASE_URL: "https://api.deepseek.com/v1", COACH_API_KEY: "sk-deepseek-key-1234567890" }, envFilePath: none1, repoEnvPath: none2 });
		ok(st.api.provider === "openai" && st.api.baseUrl === "https://api.deepseek.com/v1" && st.api.masked === "sk-d...7890" && st.api.configured === true, "e status openai/masked");
		const stG = buildHubStatus({}, { env: { COACH_PROVIDER: "gemini", GEMINI_API_KEY: "AIzaSyABCDEFGH12345678" }, envFilePath: none1, repoEnvPath: none2 });
		ok(stG.api.provider === "gemini" && stG.api.baseUrl === "" && stG.api.masked === "AIza...5678", "e status gemini");

		// d) 切回 gemini 清空 COACH_BASE_URL
		const d = save(null, { provider: "gemini", baseUrl: "https://api.deepseek.com/v1", apiKey: "AIzaSyGeminiKey123456", model: "gemini-x" });
		txt = fs.readFileSync(env, "utf8");
		ok(d.ok && d.masked === "AIza...3456" && c.sync === 3, "d switch gemini");
		ok(!txt.includes("COACH_BASE_URL") && txt.includes("COACH_PROVIDER=gemini") && txt.includes("GEMINI_API_KEY=AIzaSyGeminiKey123456") && txt.includes("COACH_MODEL=gemini-x"), "d env cleared");
		ok(!Object.prototype.hasOwnProperty.call(process.env, "COACH_BASE_URL") && process.env.COACH_PROVIDER === "gemini" && process.env.GEMINI_API_KEY === "AIzaSyGeminiKey123456", "d process.env cleared");

		// f) 基础版：保存密钥被安静拒绝，不写 .env.local、不触发 syncConfig
		const beforeBasic = fs.readFileSync(env, "utf8");
		process.env.HS_EDITION = "basic";
		const f = save(null, "AIzaSyBasicKey1234567890");
		ok(f.ok === false && f.configured === false && f.masked === "" && f.message.includes("基础版") && f.message.includes("纯本地") && f.edition === "basic", "f basic refuses key quietly");
		ok(fs.readFileSync(env, "utf8") === beforeBasic && c.sync === 3 && process.env.GEMINI_API_KEY === "AIzaSyGeminiKey123456", "f basic no write/no sync");
		delete process.env.HS_EDITION;
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
		for (const k of ENV_KEYS) {
			if (Object.prototype.hasOwnProperty.call(saved, k)) process.env[k] = saved[k];
			else delete process.env[k];
		}
	}
	console.log("  [PASS] 字符串兼容 + OpenAI/DeepSeek 保存 + 非法 URL 拒绝 + 切回 Gemini 清空端点 + 基础版安静拒绝保存密钥 + 状态回传 provider/baseUrl/masked");
};
