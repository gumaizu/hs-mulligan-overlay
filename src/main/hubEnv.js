"use strict";

/** 圣光罗盘 Hub 环境文件读写与密钥脱敏（自 hubIpc.js 拆出，行为不变）。 */

const fs = require("fs");
const path = require("path");
const { parseEnvText } = require("../core/envLocal");

const REPO_ENV_PATH = path.join(__dirname, "../../.env.local");

const ENV_KEY_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

function maskKey(raw) {
	const s = String(raw == null ? "" : raw).trim();
	if (!s) return "";
	if (s.length <= 8) return "****";
	return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function upsertEnvFile(fsImpl, filePath, updates) {
	const keys = Object.keys(updates || {});
	let lines = [];
	try {
		if (fsImpl.existsSync(filePath)) lines = String(fsImpl.readFileSync(filePath, "utf8")).split(/\r?\n/);
	} catch {
		lines = [];
	}
	const out = [];
	const seen = new Set();
	for (const line of lines) {
		const m = ENV_KEY_RE.exec(line);
		if (m && keys.includes(m[1])) {
			const k = m[1];
			if (seen.has(k)) continue;
			seen.add(k);
			const v = updates[k];
			if (v !== "" && v != null) out.push(`${k}=${v}`);
			continue;
		}
		out.push(line);
	}
	for (const k of keys) {
		if (seen.has(k)) continue;
		const v = updates[k];
		if (v !== "" && v != null) out.push(`${k}=${v}`);
	}
	const text = out.join("\n").replace(/\n+$/, "") + "\n";
	try {
		fsImpl.mkdirSync(path.dirname(filePath), { recursive: true });
	} catch {
		// ignore
	}
	fsImpl.writeFileSync(filePath, text, "utf8");
}

function readEnvFile(p) {
	try {
		if (p && fs.existsSync(p)) return parseEnvText(fs.readFileSync(p, "utf8"));
	} catch {
		// ignore
	}
	return {};
}

module.exports = { REPO_ENV_PATH, ENV_KEY_RE, maskKey, upsertEnvFile, readEnvFile };
