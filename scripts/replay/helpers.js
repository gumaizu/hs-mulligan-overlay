"use strict";

// 测试共用的夹具数据、路径与工具函数。拆分自原来的 scripts/replay.js，内容未改动。

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { PowerLogParser } = require("../../src/core/powerParser");
const { inspectLogConfig, ensurePowerLogConfig } = require("../../src/core/logConfig");
const { DataClient, parseMulliganIndexJs, parseArchShardJs, buildCardIdIndex, buildDbfIdIndex } = require("../../src/core/dataClient");
const {
  parseMulliganDataJs,
  resolveLocalPayload,
  readLocalPayload,
  statLocalPayload,
  compareTimestamps,
} = require("../../src/core/localDataSource");
const {
  decodeDeckstring,
  matchDeckByCode,
  matchDeckByClassAndHand,
  DecksLogParser,
} = require("../../src/core/deckDetector");
const { TrackerEngine, formatProbPct } = require("../../src/core/trackerEngine");
const { predictOpponent } = require("../../src/core/opponentPredictor");
const { MatchHistoryStore, formatLocalDateKey } = require("../../src/core/matchHistory");
const { DeviationTracker } = require("../../src/core/deviationTracker");
const { evaluateBoard } = require("../../src/core/tacticalEngine");
const { evaluateMulligan, seOfImpact } = require("../../src/core/matcher");

const FIXTURES_DIR = path.join(__dirname, "..", "fixtures");

const OFFLINE_SAMPLE_DECK = {
  分区: "主流",
  场次档: "≥1万场",
  职业: "战士",
  职业英文: "warrior",
  卡组原型: "尤格战",
  卡组原型英文: "yogg-warrior",
  卡组代码: "AAECAQcG69YHstgHq+AH3fEHj/cHw4sIDOPmBqWFB8eHB+iHB5XCB5vCB5zCB6ngB/vgB5L3B5v3B4f8BwAA",
  总场次: 58450,
  "总胜率(%)": 56.67,
  对阵分布: [
    {
      对手职业: "萨满祭司",
      对手职业英文: "shaman",
      场次: 10574,
      "占比(%)": 18.09,
      "胜率(%)": 52.91,
      先手场次: 5228,
      "先手胜率(%)": 60.12,
      后手场次: 5346,
      "后手胜率(%)": 45.87,
    },
    {
      对手职业: "法师",
      对手职业英文: "mage",
      场次: 4129,
      "占比(%)": 7.06,
      "胜率(%)": 62.7,
      先手场次: 2083,
      "先手胜率(%)": 69.18,
      后手场次: 2046,
      "后手胜率(%)": 56.11,
    },
  ],
  对手留牌: {
    萨满祭司: {
      场次: 10574,
      "胜率(%)": 52.91,
      留: [
        ["BE_558", "石头护手", 91.96, 6.61, 2208],
        ["BE_561", "起源熔炉", 82.54, 2.18, 2085],
      ],
      换: [
        ["BE_572", "托维尔先锋", 78.47, -3.1, 1914],
        ["FIR_929", "活体烈焰", 79.66, -2.37, 1990],
      ],
    },
    法师: {
      场次: 4129,
      "胜率(%)": 62.7,
      留: [
        ["BE_572", "托维尔先锋", 84.38, 3.29, 794],
        ["BE_558", "石头护手", 88.89, 1.12, 864],
      ],
      换: [
        ["CORE_REV_990", "赤红深渊", 27.37, -2.45, 266],
        ["BE_561", "起源熔炉", 82.43, -1.98, 788],
      ],
    },
  },
  先后手留牌: {
    先手: {
      场次: 32242,
      "胜率(%)": 61.88,
      卡牌列表: [
        {
          卡牌ID: "BE_558",
          卡牌名称: "石头护手",
          费用: 1,
          "留牌率(%)": 91.2,
          "起手胜率(%)": 64.91,
          "起手胜率增益(%)": 3.03,
          换牌后在手次数: 9630,
        },
        {
          卡牌ID: "FIR_929",
          卡牌名称: "活体烈焰",
          费用: 2,
          "留牌率(%)": 79.42,
          "起手胜率(%)": 61.39,
          "起手胜率增益(%)": -0.49,
          换牌后在手次数: 8853,
        },
      ],
    },
    后手: {
      场次: 26208,
      "胜率(%)": 50.26,
      卡牌列表: [
        {
          卡牌ID: "BE_558",
          卡牌名称: "石头护手",
          费用: 1,
          "留牌率(%)": 90.54,
          "起手胜率(%)": 55.27,
          "起手胜率增益(%)": 5.01,
          换牌后在手次数: 10181,
        },
        {
          卡牌ID: "BE_561",
          卡牌名称: "起源熔炉",
          费用: 3,
          "留牌率(%)": 85.09,
          "起手胜率(%)": 54.29,
          "起手胜率增益(%)": 4.03,
          换牌后在手次数: 9853,
        },
        {
          卡牌ID: "BE_572",
          卡牌名称: "托维尔先锋",
          费用: 2,
          "留牌率(%)": 81.67,
          "起手胜率(%)": 49.41,
          "起手胜率增益(%)": -0.85,
          换牌后在手次数: 9445,
        },
        {
          卡牌ID: "CORE_REV_990",
          卡牌名称: "赤红深渊",
          费用: 1,
          "留牌率(%)": 30.74,
          "起手胜率(%)": 49.5,
          "起手胜率增益(%)": -0.76,
          换牌后在手次数: 5517,
        },
      ],
    },
  },
};

const OFFLINE_DBF_MAP = {
  "100001": ["BE_558", "石头护手", 1, "M", 0, 0, 0],
  "100002": ["BE_561", "起源熔炉", 3, "S", 0, 0, 0],
  "100003": ["BE_572", "托维尔先锋", 2, "M", 0, 0, 0],
  "100004": ["CORE_REV_990", "赤红深渊", 1, "L", 0, 0, 0],
  "100005": ["BE_855", "真实样本随从", 3, "M", 0, 0, 0],
  "100006": ["TIME_702", "潮起潮落", 2, "S", 0, 0, 0],
  "100007": ["CATA_136", "真实样本法术A", 1, "S", 0, 0, 0],
  "100008": ["BE_208", "真实样本法术B", 2, "S", 0, 0, 0],
  "100009": ["TIME_701", "时光扭曲", 1, "S", 0, 0, 0],
  "100010": ["JAIL_860", "典狱长之佑", 4, "S", 0, 0, 0],
  "100011": ["CORE_CS2_029", "火球术", 4, "S", 0, 1, 0],
  "100012": ["TTN_450t", "疫病", 1, "S", 0, 0, 0],
  "100013": ["TLC_460", "禁忌序列", 1, "S", -1, 0, 0],
  "100014": ["BE_150", "线圈携载机", 2, "M", 0, 0, 0],
  "100015": ["CORE_EDR_004_2026", "迅猛龙先锋", 3, "M", 0, 0, 0],
  "100016": ["TLC_EVENT_400", "围攻城门", 1, "S", 2, 0, 0],
  "100099": ["TECH_TEST_999", "测试针对牌", 4, "M", 0, 0, 0],
};

function runParserFixture(filename) {
  const parser = new PowerLogParser();
  const events = [];
  parser.on("game:create", (s) => events.push({ type: "game:create", state: s }));
  parser.on("mulligan:start", (s) => events.push({ type: "mulligan:start", state: s }));
  parser.on("mulligan:end", (s) => events.push({ type: "mulligan:end", state: s }));
  parser.on("game:end", (s) => events.push({ type: "game:end", state: s }));

  const text = fs.readFileSync(path.join(FIXTURES_DIR, filename), "utf8");
  parser.feedText(text);
  return { parser, events };
}

function encodeSyntheticDeck({ format = 2, hero = 274, cardsMap }) {
  const out = [];
  const writeVarint = (v) => {
    let n = v >>> 0;
    while (n >= 0x80) {
      out.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    out.push(n);
  };
  writeVarint(0);
  writeVarint(1);
  writeVarint(format);
  writeVarint(1);
  writeVarint(hero);
  const once = [];
  const twice = [];
  const more = [];
  for (const [id, cnt] of cardsMap.entries()) {
    if (cnt === 1) once.push(id);
    else if (cnt === 2) twice.push(id);
    else if (cnt > 2) more.push([id, cnt]);
  }
  writeVarint(once.length);
  once.forEach(writeVarint);
  writeVarint(twice.length);
  twice.forEach(writeVarint);
  writeVarint(more.length);
  more.forEach(([id, c]) => {
    writeVarint(id);
    writeVarint(c);
  });
  return Buffer.from(out).toString("base64");
}

/**
 * 极简事件发射器桩（D50）：只实现 `on` / `emit` / `names`，
 * 够用来驱动 `parserEvents` 这类「订阅 → 分发」模块，不引入 EventEmitter 的额外语义。
 */
function mkEmitter() {
  const handlers = {};
  return {
    handlers,
    on(ev, fn) {
      (handlers[ev] = handlers[ev] || []).push(fn);
      return this;
    },
    emit(ev, payload) {
      for (const fn of handlers[ev] || []) fn(payload);
    },
    names() {
      return Object.keys(handlers);
    },
  };
}

/**
 * 调用计数器（D50）：`spy.count(name)` 断言次数，`spy.calls[name][0]` 取首次实参。
 * 比给每个回调写一个 jest.fn 轻，且能一眼看出「谁没被调」。
 */
function mkSpy() {
  const calls = {};
  return {
    calls,
    fn(name) {
      return (...args) => {
        (calls[name] = calls[name] || []).push(args);
      };
    },
    count(name) {
      return (calls[name] || []).length;
    },
  };
}

/**
 * 假元素（D53）：渲染层视图的桩。
 *
 * 只实现视图真正会碰的几个面：classList / dataset / innerHTML / textContent /
 * hidden / querySelectorAll。够用来断言「给了什么状态吐了什么片段」，
 * 又不至于把 jsdom 这类重依赖拖进纯 Node 回放。
 */
function mkEl(id) {
  const set = new Set();
  const el = {
    id,
    hidden: false,
    textContent: "",
    innerHTML: "",
    title: "",
    className: "",
    value: "",
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    scrollHeight: 240,
    listeners: {},
    classList: {
      add: (...cs) => cs.forEach((c) => set.add(c)),
      remove: (...cs) => cs.forEach((c) => set.delete(c)),
      contains: (c) => set.has(c),
      toggle: (c, on) => {
        const want = on === undefined ? !set.has(c) : Boolean(on);
        if (want) set.add(c);
        else set.delete(c);
        return want;
      },
    },
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    },
    removeAttribute(name) {
      if (name === "title") this.title = "";
      delete this.dataset[name];
    },
    focus() {},
    querySelectorAll() {
      return [];
    },
  };
  return el;
}

/** 一次造出渲染入口要的全部节点（键名与 domRefs.IDS 一致）。 */
function mkEls(ids) {
  const els = {};
  for (const id of ids) els[id] = mkEl(id);
  return els;
}

module.exports = {
  assert,
  mkEmitter,
  mkSpy,
  mkEl,
  mkEls,
  fs,
  os,
  path,
  PowerLogParser,
  inspectLogConfig,
  ensurePowerLogConfig,
  DataClient,
  parseMulliganIndexJs,
  parseArchShardJs,
  buildCardIdIndex,
  buildDbfIdIndex,
  parseMulliganDataJs,
  resolveLocalPayload,
  readLocalPayload,
  statLocalPayload,
  compareTimestamps,
  decodeDeckstring,
  matchDeckByCode,
  matchDeckByClassAndHand,
  DecksLogParser,
  TrackerEngine,
  formatProbPct,
  predictOpponent,
  MatchHistoryStore,
  formatLocalDateKey,
  DeviationTracker,
  evaluateBoard,
  evaluateMulligan,
  seOfImpact,
  FIXTURES_DIR,
  OFFLINE_SAMPLE_DECK,
  OFFLINE_DBF_MAP,
  runParserFixture,
  encodeSyntheticDeck,
};
