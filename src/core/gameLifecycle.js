"use strict";

// 对局生命周期：GameEntity 上的 STEP / NEXT_STEP / TURN / STATE=COMPLETE，以及起手退出与胜负判定。
//
// 从 `powerParser.js` 拆出（2026-12-10 纯结构重构，行为零变化）。方法通过原型装配回到
// PowerLogParser，`this` 仍是解析器实例，函数体逐字保留。
//
// `STATE=COMPLETE` 是对局唯一可靠的结束信号：`game:end` 要在这里一次性带齐结算所需字段
// （见 HANDOFF §3「节流推送 + 立刻结束 = 最后一帧丢失」），不能依赖上一次推送。

const { invalidateDebugOptions } = require("./debugOptionsParser");

const gameLifecycleMethods = {
  /** TAG_CHANGE 的「GameEntity」一路：阶段推进与对局结束。 */
  _handleGameEntityTagChange(tag, value) {
    if (tag === "STEP") {
      invalidateDebugOptions(this._debugOptions);
      if (value === "BEGIN_MULLIGAN") {
        this.inBeginMulliganStep = true;
        this._initialSetupDone = true;
      } else if (value === "MAIN_READY" || value === "MAIN_START" || value === "MAIN_ACTION") {
        this.inBeginMulliganStep = false;
        this.mainGameStarted = true;
        if (this.phase === "MULLIGAN") {
          this._exitMulligan(`STEP=${value}`);
        }
      }
    } else if (tag === "NEXT_STEP") {
      if (value === "BEGIN_MULLIGAN") {
        this._initialSetupDone = true;
      } else if (value === "MAIN_READY") {
        this.inBeginMulliganStep = false;
        if (this.phase === "MULLIGAN") {
          this._exitMulligan("NEXT_STEP=MAIN_READY");
        }
      }
    } else if (tag === "TURN") {
      invalidateDebugOptions(this._debugOptions);
      const t = Number(value) || 0;
      if (t !== this.turn && (this.discoverCards.length || this.generalChoiceCards.length)) {
        this._exitDiscover("TURN_CHANGE");
      }
      this.turn = t;
      this.displayTurn = t > 0 ? Math.ceil(t / 2) : 0;
      if (t >= 2) this.mainGameStarted = true;
      this.emit("tracker:update");
    } else if (tag === "STATE" && value === "COMPLETE") {
      if (this._emittedGameEndForGame) return;
      this._emittedGameEndForGame = true;
      if (this.phase === "MULLIGAN") {
        this._exitMulligan("STATE=COMPLETE");
      }
      // 对局结束还没选完的发现（例如直接投了）要一起清掉，否则贴牌条会留在屏幕上。
      this._exitDiscover("STATE=COMPLETE");
      this._pendingDiscover = null;
      let localId = this.localPlayerId;
      if (localId == null) {
        for (const e of this.entities.values()) {
          if (e.cardId && e.zone === "HAND" && this.players.has(e.controller)) {
            localId = e.controller;
            break;
          }
        }
        if (localId != null) {
          this.localPlayerId = localId;
          this.opponentPlayerId = localId === 1 ? 2 : localId === 2 ? 1 : null;
        }
      }
      const oppId = this.opponentPlayerId != null ? this.opponentPlayerId : localId === 1 ? 2 : localId === 2 ? 1 : null;
      const result = this._resolveGameResult(localId, oppId);
      const gameEndTs = Date.now();
      const turns = this.displayTurn;
      const durationSec = this.gameStartTs
        ? Math.max(0, Math.round((gameEndTs - this.gameStartTs) / 1000))
        : 0;
      const stateBeforeIdle = this.getState();
      const fingerprint = this.gameSeed
        ? `seed:${this.gameSeed}`
        : `${this.gameStartLogTime || "no_ts"}|${stateBeforeIdle.friendlyClassZh || ""}|${stateBeforeIdle.opponentClassZh || ""}|${turns}|${result}`;
      this.phase = "IDLE";
      this.emit("game:end", {
        ...this.getState(),
        result,
        turns,
        isCoin: this.isCoin,
        friendlyClassZh: stateBeforeIdle.friendlyClassZh,
        oppClassZh: stateBeforeIdle.opponentClassZh,
        gameStartTs: this.gameStartTs,
        gameEndTs,
        durationSec,
        gameSeed: this.gameSeed,
        gameStartLogTime: this.gameStartLogTime,
        fingerprint,
      });
      this.emit("state", this.getState());
      this.emit("tracker:update");
    }
  },

  _resolveGameResult(localId, oppId) {
    const localPlayer = localId != null ? this.players.get(localId) : null;
    const oppPlayer = oppId != null ? this.players.get(oppId) : null;
    const ps = localPlayer ? localPlayer.playState : null;
    if (ps === "WON") return "win";
    if (ps === "LOST" || ps === "CONCEDED") return "loss";
    if (ps === "TIED") return "tie";

    const ops = oppPlayer ? oppPlayer.playState : null;
    if (ops === "WON") return "loss";
    if (ops === "LOST" || ops === "CONCEDED") return "win";
    if (ops === "TIED") return "tie";
    return "unknown";
  },

  _exitMulligan(reason) {
    if (this.phase !== "MULLIGAN") return;
    this.phase = "IN_GAME";
    const state = this.getState();
    this.emit("mulligan:end", { ...state, reason });
    this.emit("state", state);
  },
};

module.exports = { gameLifecycleMethods };
