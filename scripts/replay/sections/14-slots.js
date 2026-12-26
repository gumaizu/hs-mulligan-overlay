"use strict";

const H = require("../helpers");
const { assert } = H;

/**
 * 14. 选牌贴牌条的槽位几何（D24/D25）。
 *
 * 期望值全部来自 1920×1080 真实截图的像素测量，不是照着实现公式重算一遍——
 * 这样常量被改错（哪怕只改一位小数）这里就会红。
 */
module.exports = async function () {
  console.log("\n=== 14. 选牌贴牌条槽位几何断言 ===");

  const {
    LAYOUTS,
    layoutFor,
    bandEdges,
    computeStripFrame,
    clampFrameToBounds,
    CARD_GAP,
    FRAME_OVERHANG,
    MAX_STRIP_HEIGHT,
    MIN_STRIP_HEIGHT,
    COMPACT_STRIP_HEIGHT,
  } = require("../../../src/core/choiceSlots");

  // 14A: 三套常量自洽 —— 等间距、整体居中、卡顶在横幅下方
  for (const layout of Object.values(LAYOUTS)) {
    const c = layout.centers;
    assert.ok(c.length >= 3, `${layout.id} 槽位过少`);
    const gaps = [];
    for (let i = 1; i < c.length; i++) {
      assert.ok(c[i] > c[i - 1], `${layout.id} 的中心必须单调递增`);
      gaps.push(c[i] - c[i - 1]);
    }
    // 容差 0.004（1920 下约 7.7px）：中心是逐张卡做绿边框测量得来的，单卡 ±2px 的
    // 读数噪声会让相邻间距差出 4px 左右，卡死 0.002 只会误报。常量写错（例如 0.132
    // 敲成 0.123）仍然会被这条拦住。
    for (const g of gaps) {
      assert.ok(
        Math.abs(g - gaps[0]) < 0.004,
        `${layout.id} 槽位必须等间距，实际 ${gaps.map((x) => x.toFixed(4))}`
      );
    }
    // 等间距之外还得是「牌不重叠、也没散到离谱」：间距必须大于卡宽，但空档不超过一个卡宽。
    // 先手 3 张实测空档 116px ≈ 半个卡宽多一点（炉石这一行是固定宽度铺开的），
    // 卡死「半个卡宽」会误报。
    for (const g of gaps) {
      assert.ok(g > layout.cardWidth, `${layout.id} 槽位重叠了：间距 ${g.toFixed(4)} < 卡宽`);
      assert.ok(
        g - layout.cardWidth < layout.cardWidth,
        `${layout.id} 牌间空隙过大：${(g - layout.cardWidth).toFixed(4)}`
      );
    }
    const groupCenter = (c[0] + c[c.length - 1]) / 2;
    const expectedCenter = layout.id === "arenaDraft3" ? 0.412 : 0.5;
    assert.ok(
      Math.abs(groupCenter - expectedCenter) < 0.006,
      `${layout.id} 水平中心应约 ${expectedCenter}，实际 ${groupCenter.toFixed(4)}`
    );
    assert.ok(layout.cardWidth > 0 && layout.cardWidth < gaps[0] + 0.01, `${layout.id} 卡宽异常`);
    assert.ok(
      layout.cardTop > layout.bannerBottom + 0.05,
      `${layout.id} 横幅下沿与卡顶之间必须留出空隙`
    );
  }

  // 14B: 布局路由 —— 张数对不上宁可不显示，也不贴错位
  assert.strictEqual(layoutFor("mulligan", 4).id, "mulligan4");
  assert.strictEqual(layoutFor("mulligan", 3).id, "mulligan3");
  assert.strictEqual(layoutFor("discover", 3).id, "discover3");
  assert.strictEqual(layoutFor("discover", 4), null, "发现只做 3 选项（D24）");
  assert.strictEqual(layoutFor("mulligan", 5), null);
  assert.strictEqual(layoutFor("mulligan", 0), null);
  assert.strictEqual(layoutFor("mulligan", null), null);

  // 14C: 1920×1080 下必须落在实测像素上（±2px）
  // slots[].center 是「窗口内局部坐标」，换算成屏幕坐标要加窗口的 x。
  const rect1080 = { x: 0, y: 0, width: 1920, height: 1080 };
  const m4 = computeStripFrame({ gameRect: rect1080, layout: LAYOUTS.mulligan4 });
  const expectM4 = [579.5, 838.7, 1092.1, 1346.3]; // 截图实测中心
  m4.slots.forEach((s, i) => {
    assert.ok(
      Math.abs(m4.x + s.center - expectM4[i]) <= 2,
      `后手第 ${i + 1} 槽中心应为 ${expectM4[i]}，实际 ${m4.x + s.center}`
    );
  });

  const d3 = computeStripFrame({ gameRect: rect1080, layout: LAYOUTS.discover3 });
  const expectD3 = [564, 951.5, 1338];
  d3.slots.forEach((s, i) => {
    assert.ok(
      Math.abs(d3.x + s.center - expectD3[i]) <= 2,
      `发现第 ${i + 1} 槽中心应为 ${expectD3[i]}，实际 ${d3.x + s.center}`
    );
  });

  // 先手 3 张：2026-12-10 真机截图实测（原来那套是按后手间距推导的，实测比它宽 33%）
  const m3 = computeStripFrame({ gameRect: rect1080, layout: LAYOUTS.mulligan3 });
  const expectM3 = [622.2, 964.7, 1303.4];
  m3.slots.forEach((s, i) => {
    assert.ok(
      Math.abs(m3.x + s.center - expectM3[i]) <= 2,
      `先手第 ${i + 1} 槽中心应为 ${expectM3[i]}，实际 ${m3.x + s.center}`
    );
  });

  // 卡宽也要对上：后手 223.7、发现 280（截图实测均值）
  assert.ok(Math.abs(m4.slots[0].width - 223.7) <= 2, `后手卡宽应约 224，实际 ${m4.slots[0].width}`);
  assert.ok(Math.abs(d3.slots[0].width - 280) <= 2, `发现卡宽应约 280，实际 ${d3.slots[0].width}`);

  // 14D: 窗口矩形 = 首尾卡片外沿；底边 = 卡顶上方 CARD_GAP + FRAME_OVERHANG
  assert.strictEqual(m4.x, Math.round(0.3018 * 1920 - (0.1165 * 1920) / 2));
  assert.strictEqual(
    m4.width,
    Math.round(0.7012 * 1920 + (0.1165 * 1920) / 2) - m4.x
  );
  assert.strictEqual(
    m4.bottom,
    Math.round(0.322 * 1080) - CARD_GAP - FRAME_OVERHANG,
    "底边应让开卡顶 + 异形框探出的部分"
  );
  assert.strictEqual(d3.bottom, Math.round(0.303 * 1080) - CARD_GAP - FRAME_OVERHANG);
  // 真机截图实测：中间那张传说牌的龙框最高点在 y=326，条压上去就是 13px 重叠。
  assert.ok(
    326 - m4.bottom >= 3,
    `底边必须抬到龙框最高点之上，实际 bottom=${m4.bottom}`
  );
  assert.ok(m4.maxHeight <= MAX_STRIP_HEIGHT && m4.maxHeight >= MIN_STRIP_HEIGHT);
  assert.ok(d3.maxHeight <= MAX_STRIP_HEIGHT && d3.maxHeight >= MIN_STRIP_HEIGHT);
  assert.ok(
    m4.bottom - m4.maxHeight > 0.228 * 1080,
    "贴牌条顶边不得压到「起始手牌」横幅下沿"
  );

  // 14E: 比例与分辨率无关；小屏高度自动收窄但不低于下限
  for (const [w, h] of [[2560, 1440], [1280, 720]]) {
    const f = computeStripFrame({ gameRect: { x: 0, y: 0, width: w, height: h }, layout: LAYOUTS.mulligan4 });
    f.slots.forEach((s, i) => {
      const ratio = (f.x + s.center) / w;
      assert.ok(
        Math.abs(ratio - LAYOUTS.mulligan4.centers[i]) < 0.002,
        `${w}x${h} 下第 ${i + 1} 槽比例漂了：${ratio.toFixed(4)}`
      );
    });
    assert.ok(f.maxHeight >= MIN_STRIP_HEIGHT, `${w}x${h} 下高度不得低于下限`);
    assert.ok(f.maxHeight <= MAX_STRIP_HEIGHT);
  }
  const f720 = computeStripFrame({ gameRect: { x: 0, y: 0, width: 1280, height: 720 }, layout: LAYOUTS.mulligan4 });
  assert.ok(f720.maxHeight < m4.maxHeight, "720p 的空隙更小，上限应随之收紧");

  // 14F: 校准偏移只平移，不改尺寸
  const shifted = computeStripFrame({ gameRect: rect1080, layout: LAYOUTS.mulligan4, offsetX: 12, offsetY: -8 });
  assert.strictEqual(shifted.x, m4.x + 12);
  assert.strictEqual(shifted.bottom, m4.bottom - 8);
  assert.strictEqual(shifted.width, m4.width);
  assert.deepStrictEqual(shifted.slots, m4.slots);

  // 14G: 槽位局部坐标自洽 —— 首槽贴左边，末槽贴右边
  assert.strictEqual(m4.slots[0].left, 0, "首槽 left 必须为 0");
  const lastM4 = m4.slots[m4.slots.length - 1];
  assert.ok(Math.abs(lastM4.left + lastM4.width - m4.width) <= 1, "末槽右沿必须贴窗口右边界");
  assert.strictEqual(m4.slots.length, 4);
  assert.strictEqual(d3.slots.length, 3);

  // 14H: 边界夹取 —— 校准偏出屏幕时要拉回来
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const outRight = clampFrameToBounds({ ...m4, x: 1900 }, bounds);
  assert.strictEqual(outRight.x, 1920 - m4.width, "超出右边界应被夹回");
  const outTop = clampFrameToBounds({ ...m4, bottom: 5 }, bounds);
  assert.strictEqual(outTop.bottom, m4.maxHeight, "顶边不得越过屏幕上沿");
  const inside = clampFrameToBounds(m4, bounds);
  assert.deepStrictEqual(inside, m4, "本来就在屏幕内的不要动");

  // 14I: 异常输入不炸
  assert.strictEqual(computeStripFrame({}), null);
  assert.strictEqual(computeStripFrame({ gameRect: rect1080 }), null);
  assert.strictEqual(computeStripFrame({ gameRect: { x: 0, y: 0, width: 0, height: 0 }, layout: LAYOUTS.mulligan4 }), null);
  assert.strictEqual(bandEdges(LAYOUTS.mulligan4).left, 0.3018 - 0.1165 / 2);

  // 14J: 紧凑档阈值（D26）—— 放大字号后两行约 47 DIP，可用高度不足时必须降级
  assert.strictEqual(COMPACT_STRIP_HEIGHT, 48);
  assert.ok(
    m4.maxHeight >= COMPACT_STRIP_HEIGHT,
    `1080p 100% 应用放大字号，实际可用 ${m4.maxHeight}`
  );
  // 125%：DIP 变成 1536×864，空隙 81 - 30 = 51，仍够两行放大
  const at125 = computeStripFrame({
    gameRect: { x: 0, y: 0, width: 1536, height: 864 },
    layout: LAYOUTS.mulligan4,
  });
  assert.ok(at125.maxHeight >= COMPACT_STRIP_HEIGHT, `125% 下应仍用正常字号，实际 ${at125.maxHeight}`);
  // 150%：1280×720，空隙 68 - 30 = 38 → 被 MIN 抬到 40，必须降级，否则第二行被裁
  const at150 = computeStripFrame({
    gameRect: { x: 0, y: 0, width: 1280, height: 720 },
    layout: LAYOUTS.mulligan4,
  });
  assert.ok(at150.maxHeight < COMPACT_STRIP_HEIGHT, `150% 下必须降级为紧凑字号，实际 ${at150.maxHeight}`);

  console.log(
    "  [PASS] 三套槽位比例（等间距/居中/实测像素对齐）+ 窗口矩形（让开异形框/高度上限）+ 分辨率无关 + 校准偏移 + 边界夹取 + 紧凑档阈值（100%/125% 正常、150% 降级）"
  );
};
