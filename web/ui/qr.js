/*
 * qr.js - 純 JS の QR Code Model 2 エンコーダ（外部依存なし・ISO/IEC 18004 準拠）
 * 誤り訂正レベル M・Byte モード（UTF-8）・Version 1〜40 対応（最大 2,331 バイト）
 *
 * 本ファイルは Project Nayuki の QR Code generator library（MIT License）のアルゴリズム・
 * 実装構造（rawDataModules・alignmentPatternCoords・GF(256)/RS 計算・N3 7要素履歴走査等）を
 * 参考に純 JS（Byte モード・EC Level M 専用）として実装したものであるため、以下に元の
 * 著作権表示および MIT ライセンス文を明記する。
 *
 * QR Code generator library (TypeScript / JavaScript)
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in
 *   the Software.
 */

// Version 1〜40 の誤り訂正レベル M: [1ブロックあたり EC コード語数, 総ブロック数]
const EC_M_TABLE = [
  null,
  [10, 1], [16, 1], [26, 1], [18, 2], [24, 2],
  [16, 4], [18, 4], [22, 4], [22, 5], [26, 5],
  [30, 5], [22, 8], [22, 9], [24, 9], [24, 10],
  [28, 10], [28, 11], [26, 13], [26, 14], [26, 16],
  [26, 17], [28, 17], [28, 18], [28, 20], [28, 21],
  [28, 23], [28, 25], [28, 26], [28, 28], [28, 29],
  [28, 31], [28, 33], [28, 35], [28, 37], [28, 38],
  [28, 40], [28, 43], [28, 45], [28, 47], [28, 49],
];

// EC Level M のフォーマットビット値 = 0（二進 00）
const EC_FORMAT_BITS_M = 0;

// 総生データビット数（機能パターン配置後のデータ＋EC モジュール数）
function rawDataModules(ver) {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

// 総コード語数
function totalCodewords(ver) {
  return Math.floor(rawDataModules(ver) / 8);
}

// Level M のデータコード語数
function dataCodewordsM(ver) {
  const [ecPerBlock, numBlocks] = EC_M_TABLE[ver];
  return totalCodewords(ver) - ecPerBlock * numBlocks;
}

// Byte モードの最大格納バイト数（Level M）
function maxByteCapacityM(ver) {
  const totalBits = dataCodewordsM(ver) * 8;
  const countBits = ver <= 9 ? 8 : 16;
  return Math.floor((totalBits - 4 - countBits) / 8);
}

// Alignment Pattern の中心座標リスト（Version 1〜40）
function alignmentPatternCoords(ver) {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const size = ver * 4 + 17;
  const step = ver === 32 ? 26 : Math.ceil((size - 13) / (numAlign - 1) / 2) * 2;
  const coords = [6];
  for (let pos = size - 7; coords.length < numAlign; pos -= step) {
    coords.splice(1, 0, pos);
  }
  return coords;
}

// GF(256) 乗算（原始多項式 0x11d: x^8 + x^4 + x^3 + x^2 + 1）
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

// リード・ソロモン生成多項式（最高次の係数 1 を除いた degree 個の係数）
function rsGenerator(degree) {
  const coef = new Uint8Array(degree);
  coef[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      coef[j] = gfMul(coef[j], root);
      if (j + 1 < degree) coef[j] ^= coef[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return coef;
}

// リード・ソロモン剰余（EC コード語）を計算
function rsRemainder(data, gen) {
  const rem = new Uint8Array(gen.length);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < rem.length - 1; j++) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j], factor);
    }
    rem[rem.length - 1] = gfMul(gen[rem.length - 1], factor);
  }
  return rem;
}

// データを Byte モード（Level M）でパディング済みのデータコード語列へ変換
function buildDataCodewords(bytes, ver) {
  const capacity = dataCodewordsM(ver);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // モード指示子: Byte = 0100
  pushBits(0b0100, 4);
  // 文字数指示子
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  // ペイロードバイト列
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const capacityBits = capacity * 8;
  // 終端パターン（最大 4 bit）
  const termLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, termLen);
  // バイト境界パディング
  const padZero = (8 - (bits.length % 8)) % 8;
  pushBits(0, padZero);

  const out = new Uint8Array(capacity);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    out[idx++] = b;
  }
  // 埋め草コード語（0xEC, 0x11 交互）
  for (let padByte = 0xec; idx < capacity; padByte ^= 0xec ^ 0x11) {
    out[idx++] = padByte;
  }
  return out;
}

// ブロック分割・RS 符号化・インターリーブ
function addEccAndInterleave(data, ver) {
  const [ecPerBlock, numBlocks] = EC_M_TABLE[ver];
  const rawCodewords = totalCodewords(ver);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);
  const shortDataLen = shortBlockLen - ecPerBlock;
  const gen = rsGenerator(ecPerBlock);

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const dLen = shortDataLen + (i < numShortBlocks ? 0 : 1);
    const block = data.subarray(offset, offset + dLen);
    offset += dLen;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, gen));
  }

  const out = new Uint8Array(rawCodewords);
  let pos = 0;
  const maxDataLen = shortDataLen + (numShortBlocks < numBlocks ? 1 : 0);
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) out[pos++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      out[pos++] = ecBlocks[b][i];
    }
  }
  return out;
}

// 機能パターンの描画（modules: 0/1, isFunc: 0/1）
function setupFunctionPatterns(ver, size) {
  const modules = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    const idx = r * size + c;
    modules[idx] = dark ? 1 : 0;
    isFunc[idx] = 1;
  };

  // Timing Patterns
  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Finder Patterns (7x7) + Separators (9x9 領域)
  const drawFinder = (cr, cc) => {
    for (let dr = -4; dr <= 4; dr++) {
      for (let dc = -4; dc <= 4; dc++) {
        const r = cr + dr;
        const c = cc + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dr), Math.abs(dc));
        setFunc(r, c, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  // Alignment Patterns (5x5)
  const coords = alignmentPatternCoords(ver);
  const n = coords.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      const cr = coords[i];
      const cc = coords[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Format Information 領域を予約（値自体はマスク確定後に描画）
  for (let i = 0; i <= 5; i++) setFunc(8, i, false);
  setFunc(8, 7, false);
  setFunc(8, 8, false);
  setFunc(7, 8, false);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, false);
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, false);
  // Dark Module
  setFunc(size - 8, 8, true);

  // Version Information (Version 7〜40)
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  return { modules, isFunc };
}

// フォーマット情報（15 bit, BCH(15,5) ^ 0x5412）を描画
function drawFormatBits(modules, size, mask) {
  const data = (EC_FORMAT_BITS_M << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;

  const setBit = (r, c, bitIdx) => {
    modules[r * size + c] = (bits >>> bitIdx) & 1;
  };
  // 左上周辺（LSB が (8,0) 側ではなく、bit 0 が (0,8) 側＝ISO/IEC 18004 Fig. 25）
  for (let i = 0; i <= 5; i++) setBit(i, 8, i);
  setBit(7, 8, 6);
  setBit(8, 8, 7);
  setBit(8, 7, 8);
  for (let i = 9; i < 15; i++) setBit(8, 14 - i, i);

  // 右上・左下周辺
  for (let i = 0; i < 8; i++) setBit(8, size - 1 - i, i);
  for (let i = 8; i < 15; i++) setBit(size - 15 + i, 8, i);
  // Dark Module
  modules[(size - 8) * size + 8] = 1;
}

// Zig-zag 配置でデータ＋EC コード語を未予約モジュールへ埋める
function placeCodewords(modules, isFunc, size, codewords) {
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const idx = r * size + c;
        if (isFunc[idx]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
        }
        modules[idx] = dark;
        bitIdx++;
      }
    }
  }
}

// マスク条件（0〜7）
function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return ((r + c) & 1) === 0;
    case 1: return (r & 1) === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) & 1) === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return ((((r * c) % 2) + ((r * c) % 3)) & 1) === 0;
    case 7: return ((((r + c) % 2) + ((r * c) % 3)) & 1) === 0;
    default: return false;
  }
}

function applyMask(modules, isFunc, size, mask) {
  for (let r = 0; r < size; r++) {
    const rowOff = r * size;
    for (let c = 0; c < size; c++) {
      const idx = rowOff + c;
      if (!isFunc[idx] && maskBit(mask, r, c)) {
        modules[idx] ^= 1;
      }
    }
  }
}

// ペナルティスコア計算（ISO/IEC 18004 Section 7.8.3.1）
function calcPenalty(modules, size) {
  let score = 0;

  // N1: 水平・垂直の同色連続（5連続以上で 3 + (len - 5)）
  // N3: 1:1:3:1:1 パターン（前後いずれかに白4連続）
  const checkFinderLike = (hist) => {
    const n = hist[1];
    if (n <= 0) return 0;
    const core = hist[2] === n && hist[3] === 3 * n && hist[4] === n && hist[5] === n;
    if (!core) return 0;
    let pts = 0;
    if (hist[0] >= 4 * n) pts += 40;
    if (hist[6] >= 4 * n) pts += 40;
    return pts;
  };

  // 水平走査
  for (let r = 0; r < size; r++) {
    let runColor = -1;
    let runLen = 0;
    const hist = [0, 0, 0, 0, 0, 0, 0];
    const rowOff = r * size;
    for (let c = 0; c < size; c++) {
      const color = modules[rowOff + c];
      if (color === runColor) {
        runLen++;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        if (runColor !== -1) {
          hist.pop();
          hist.unshift(runLen);
          if (runColor === 0) score += checkFinderLike(hist);
        }
        runColor = color;
        runLen = 1;
      }
    }
    hist.pop();
    hist.unshift(runLen);
    if (runColor === 0) score += checkFinderLike(hist);
    else {
      hist.pop();
      hist.unshift(0);
      score += checkFinderLike(hist);
    }
  }

  // 垂直走査
  for (let c = 0; c < size; c++) {
    let runColor = -1;
    let runLen = 0;
    const hist = [0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < size; r++) {
      const color = modules[r * size + c];
      if (color === runColor) {
        runLen++;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        if (runColor !== -1) {
          hist.pop();
          hist.unshift(runLen);
          if (runColor === 0) score += checkFinderLike(hist);
        }
        runColor = color;
        runLen = 1;
      }
    }
    hist.pop();
    hist.unshift(runLen);
    if (runColor === 0) score += checkFinderLike(hist);
    else {
      hist.pop();
      hist.unshift(0);
      score += checkFinderLike(hist);
    }
  }

  // N2: 2x2 同色ブロック
  for (let r = 0; r < size - 1; r++) {
    const row0 = r * size;
    const row1 = row0 + size;
    for (let c = 0; c < size - 1; c++) {
      const v = modules[row0 + c];
      if (v === modules[row0 + c + 1] && v === modules[row1 + c] && v === modules[row1 + c + 1]) {
        score += 3;
      }
    }
  }

  // N4: 黒モジュール比率の 50% からの乖離
  let dark = 0;
  const total = size * size;
  for (let i = 0; i < total; i++) dark += modules[i];
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  if (k > 0) score += k * 10;

  return score;
}

/**
 * 文字列を QR Code Model 2（誤り訂正レベル M・Byte モード）へエンコードする。
 * @param {string} text エンコード対象文字列（UTF-8）
 * @param {{ minVersion?: number }} [opts]
 * @returns {{ version: number, size: number, mask: number, modules: Uint8Array }}
 */
export function encodeQr(text, opts = {}) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const minVer = Math.max(1, Math.min(40, Number(opts.minVersion) || 1));
  let ver = 0;
  for (let v = minVer; v <= 40; v++) {
    if (bytes.length <= maxByteCapacityM(v)) {
      ver = v;
      break;
    }
  }
  if (!ver) {
    throw new Error(`QR コードの最大容量を超えています（${bytes.length} bytes）`);
  }

  const size = ver * 4 + 17;
  const data = buildDataCodewords(bytes, ver);
  const allCodewords = addEccAndInterleave(data, ver);
  const { modules, isFunc } = setupFunctionPatterns(ver, size);
  placeCodewords(modules, isFunc, size, allCodewords);

  // 8パターンのマスクから最小ペナルティを選択
  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(modules, isFunc, size, mask);
    drawFormatBits(modules, size, mask);
    const sc = calcPenalty(modules, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
    }
    applyMask(modules, isFunc, size, mask);
  }

  applyMask(modules, isFunc, size, bestMask);
  drawFormatBits(modules, size, bestMask);

  return { version: ver, size, mask: bestMask, modules };
}

/**
 * QR コードをクワイエットゾーン付き SVG 文字列として出力する。
 * 水平方向の連続する暗モジュールをランレングスで 1 本の <path> にまとめ、軽量・鮮明に描画する。
 * @param {string} text
 * @param {{ sizePx?: number, quietZone?: number, ariaLabel?: string }} [opts]
 */
export function qrToSvg(text, opts = {}) {
  const { version, size, modules } = encodeQr(text);
  const quiet = opts.quietZone != null ? opts.quietZone : 4;
  const full = size + quiet * 2;
  const minPx = opts.sizePx || 240;
  // 1x モニタでもモジュールの幅ムラ（エイリアシング）を防いで確実に読み取れるよう、
  // モジュール総数の整数倍（最低 2px/module）を SVG の自然幅にする
  const modulePx = Math.max(2, Math.ceil(minPx / full));
  const pixelSize = full * modulePx;
  const aria = String(opts.ariaLabel || '招待用 QR コード').replace(/"/g, '&quot;');

  const parts = [];
  for (let r = 0; r < size; r++) {
    const rowOff = r * size;
    const y = r + quiet;
    let c = 0;
    while (c < size) {
      if (!modules[rowOff + c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < size && modules[rowOff + c]) c++;
      const w = c - start;
      parts.push(`M${start + quiet},${y}h${w}v1h-${w}z`);
    }
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" ` +
    `viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="${aria}">` +
    `<rect width="${full}" height="${full}" fill="#ffffff"/>` +
    `<path d="${parts.join('')}" fill="#000000"/>` +
    `</svg>`;

  return { svg, version, size, fullSize: full, pixelSize };
}
