/**
 * ローカルエンジン: 旧 backend の API (archive/backend/api/routes/*) を、HTTP なしの関数呼び出しにしたもの。
 * Web Worker (worker/cad-worker.js) の中でも、Node のテストでも、同じコードで動く (DOM に依存しない)。
 *
 *   const engine = createEngine();          // 既定: ver2/ の assets/fonts・data を fetch (Node は fs) で読む
 *   await engine.init();
 *   const r = await engine.call('preview', params);
 *
 * 操作 (op) と旧 API の対応:
 *   preview        POST /api/preview?parts=1      {legend_mode, dims, warnings, parts:[{name, role, color?, positions, normals}]}
 *                  (画像の刻印の部品は role 'image'、color = パレットの色)
 *   generate       POST /api/generate              {bytes, warnings}  本文 {params, format, slicer, layer_height_mm}
 *   batch          POST /api/batch_generate        {bytes, errors, errors_header}
 *   printLayout    POST /api/print_layout          {bytes}
 *   platesPlan     POST /api/plates/plan           配置 (plan)
 *   platesExport   POST /api/plates/export         {bytes}
 *   recommendTilt  POST /api/print/recommend-tilt  {best, candidates, tolerance_mm}
 *   estimate       POST /api/print/estimate        estimatePrint の結果 + group, piece_count
 *   presets        GET  /api/presets
 *   fontsList      GET  /api/fonts                 {fonts, max_upload_bytes, upload_enabled}
 *   fontsAdd       POST /api/fonts                 {id, name, ...}  本文 {bytes, filename}
 *   fontsDelete    DELETE /api/fonts/{id}          {deleted}
 *   genShape       (新) 1 つの形の部品 (メッシュ) を作って返す (Worker のプールで並列に作るとき)
 *   imageSuggest   (新) 画像の刻印: 画像 (RGBA の画素か色付きの SVG) を読み、縮めて、パレットを提案する。legend_image の下書きを返す
 *   imageRegions   (新) 画像の刻印: 色を割り当てた画素と、細部を消したあとの色ごとの輪郭 (mm) を返す (画面の 2D の確認用)
 *   shapes         (新) 重い操作 (batch / printLayout / platesExport / estimate / recommendTilt) に要る形の一覧
 *
 * 重い操作は「要る形の一覧 (prepare) → 形を作る (ensureShapes) → 組み立て (finish)」の順。Worker のプールで作るときは、
 * client.js が shapes で一覧をもらい、genShape をプールに配り、できた部品を ctx.parts に入れて同じ操作を呼ぶ。
 *
 * エラーは EngineError {status, detail, message}。status は旧 API と同じ (422 = 値や形の問題、400 = 要求の形の問題、500 = 想定外)。
 * detail は文字列か、{message, colors, limit} (色数の超過) / {message, key_ids} (どのキーで失敗したか)。
 */
import { initManifold } from './geometry/wasm.js';
import { EngineError, EngineAborted, deserializeError } from './engine-errors.js';
import { generateKeycap } from './geometry/build.js';
import { normalizeParams, ParamsError } from './domain/params.js';
import { expandCounts, MAX_KEY_COUNT } from './domain/counts.js';
import { LegendDepthError } from './geometry/errors.js';
import { FontRegistry, FontError, LegendFontError, UploadError, MAX_UPLOAD_BYTES, urlLoader } from './geometry/font.js';
import { LegendSvgError } from './geometry/legend-layout.js';
import { SvgError } from './geometry/legend-svg.js';
import { legendOptions, replaceRetiredFont } from './legend-bridge.js';
import { meshToThreeArrays, meshToBinaryStl, mergeMeshes } from './export/stl.js';
import { imageSuggest, imageRegions } from './image-api.js';
import {
  paramsKey, planPlates, exportPlates, keycap3mf, buildPrintLayout3mf, buildPrintLayoutStl, buildBatchZip,
  batchErrorsHeader, checkColors, normalizePlateSettings, checkLayerHeight, PlateKeyError, ColorLimitError,
  PlateSettingsError, PackingError, BatchAborted, FORMATS, MAX_BATCH_KEYS,
} from './export/plates.js';
import { SLICERS } from './export/threemf.js';
import { recommendTilt } from './layout/tilt-area.js';
import { shapeMetrics, estimatePrint, normalizeEstimateRequest, estimateSettings, estimateGroups } from './export/estimate.js';


export { EngineError, EngineAborted, deserializeError };

const PRESETS = Object.freeze({
  printer_types: {
    fdm: { tolerance: 0.2, description: 'FDM (積層造形)' },
    sla: { tolerance: 0.05, description: 'SLA/MSLA (レジン)' },
  },
  profiles: {
    low: { cap_height: 5.6, description: '超ロープロファイル' },
    mid: { cap_height: 7.2, description: '標準ロープロファイル' },
    high: { cap_height: 9.0, description: 'やや高め' },
  },
});

const CACHE_MAX = 256;   // 形の LRU (旧 PREVIEW_CACHE_MAX と同じ)

const isNode = typeof process !== 'undefined' && !!process.versions?.node && typeof window === 'undefined'
  && typeof WorkerGlobalScope === 'undefined';
const ROOT = new URL('../../', import.meta.url);   // ver2/

/** 既定の読み込み: ブラウザ・Worker は fetch、Node は fs */
function defaultLoader() {
  if (isNode) {
    return {
      async json(rel) {
        const fs = await import('node:fs/promises');
        return JSON.parse(await fs.readFile(new URL(rel, ROOT), 'utf8'));
      },
      fontBytes: async (entry) => {
        const fs = await import('node:fs/promises');
        return new Uint8Array(await fs.readFile(new URL(`assets/fonts/${entry.file}`, ROOT)));
      },
    };
  }
  return {
    async json(rel) {
      const r = await fetch(new URL(rel, ROOT));
      if (!r.ok) throw new Error(`${rel} を読めません (HTTP ${r.status})`);
      return r.json();
    },
    fontBytes: urlLoader(new URL('assets/fonts/', ROOT).href),
  };
}

const yieldNow = () => new Promise((r) => setTimeout(r, 0));

/** 例外 -> EngineError (旧 API の status と detail に合わせる)。where は想定外のエラーの頭に付ける言葉 */
export function toEngineError(e, where = 'キャップ生成エラー') {
  if (e instanceof EngineError || e instanceof EngineAborted) return e;
  if (e?.name === 'AbortError') return new EngineAborted();
  if (e instanceof ParamsError) return new EngineError(422, e.message);
  if (e instanceof ColorLimitError) return new EngineError(422, { message: e.message, colors: e.colors, limit: e.limit });
  if (e instanceof PlateKeyError) return new EngineError(422, { message: e.message, key_ids: e.keyIds });
  if (e instanceof LegendDepthError || e instanceof PackingError || e instanceof PlateSettingsError
    || e instanceof LegendFontError || e instanceof LegendSvgError || e instanceof SvgError || e instanceof FontError) {
    return new EngineError(422, e.message);
  }
  if (e instanceof UploadError) return new EngineError(422, e.message);
  return new EngineError(500, `${where}: ${e?.message ?? e}`);
}

/** 1 つの形の結果を、Worker の間で送れる形 (メッシュは写し。キャッシュのメッシュを渡さない) にする */
function cloneEntry(entry) {
  if (entry.error) return { error: entry.error };
  return {
    parts: entry.parts.map((pt) => ({
      name: pt.name, role: pt.role, ...(pt.color ? { color: pt.color } : {}),
      mesh: { vertProperties: pt.mesh.vertProperties.slice(), numProp: pt.mesh.numProp, triVerts: pt.mesh.triVerts.slice() },
    })),
    dims: entry.dims, notes: [...entry.notes],
  };
}

/** EngineError を、Worker の間で送れる形にする (戻すのは engine-errors.js の deserializeError) */
export function serializeError(e) {
  const err = toEngineError(e);
  return { name: err.name, status: err.status ?? 0, detail: err.detail ?? err.message, message: err.message };
}

function pick(body, name, allowed, def) {
  const v = body?.[name] ?? def;
  if (!allowed.includes(v)) throw new EngineError(422, `${name}: Input should be ${allowed.map((x) => `'${x}'`).join(' or ')}`);
  return v;
}
function layerOf(body) {
  try { return checkLayerHeight(body?.layer_height_mm ?? null); } catch (e) { throw new EngineError(422, e.message); }
}
function countOf(k) {
  const c = k.count ?? 1;
  if (!Number.isInteger(c) || c < 1 || c > MAX_KEY_COUNT) {
    throw new EngineError(422, `count: 個数は 1 以上 ${MAX_KEY_COUNT} 以下の整数にしてください: ${c}`);
  }
  return c;
}
function normalizeAll(keys) {
  return keys.map((k) => {
    try { return normalizeParams(k?.params ?? {}); } catch (e) {
      throw new EngineError(422, `キー ${k?.key_id ?? '(key_id なし)'}: ${e.message}`);
    }
  });
}
function expanded(keys, normalized) {
  const list = keys.map((k, i) => [k.key_id ?? null, normalized[i], countOf(k)]);
  try { return expandCounts(list); } catch (e) { throw new EngineError(422, e.message); }   // 総数の上限 (旧版も 422)
}
/**
 * 1 つの STL にまとめるときの部品 (旧 generate_stl / build_keycap_single_parts と同じ)。inlay は刻印の部品を入れず、溝のある本体だけ
 * (重ねると同じ面が二重になり、色も分けられないため)。raised はそのまま。
 */
export function singleParts(parts, p) {
  return p?.legend_mode === 'inlay' ? parts.filter((pt) => pt.role !== 'legend' && pt.role !== 'image') : parts;
}
const singleMesh = (parts, p) => mergeMeshes(singleParts(parts, p).map((pt) => pt.mesh));

function uniqueShapes(list) {
  const uniq = new Map();
  for (const p of list) { const k = paramsKey(p); if (!uniq.has(k)) uniq.set(k, p); }
  return uniq;
}
function idsByShape(pairs) {
  const ids = new Map();
  for (const [id, p] of pairs) {
    const k = paramsKey(p);
    if (!ids.has(k)) ids.set(k, []);
    if (!ids.get(k).includes(id)) ids.get(k).push(id);
  }
  return ids;
}

/**
 * エンジンを作る。opts.loader = {json(rel), fontBytes(entry)} (省略時は fetch / fs)、opts.cacheMax。
 */
export function createEngine(opts = {}) {
  const loader = opts.loader ?? defaultLoader();
  const cacheMax = opts.cacheMax ?? CACHE_MAX;
  const cache = new Map();   // shapeKey -> entry (LRU。Map の順番 = 使った順)
  let registry = null;
  let initPromise = null;

  function init() {
    if (!initPromise) {
      initPromise = (async () => {
        await initManifold();
        try {
          const [fonts, symbols] = await Promise.all([loader.json('assets/fonts/fonts.json'), loader.json('data/legend_symbols.json')]);
          registry = new FontRegistry(fonts.fonts, { loadBytes: loader.fontBytes, paletteSymbols: symbols.symbols.map((s) => s.char) });
        } catch {
          registry = new FontRegistry([], { loadBytes: loader.fontBytes });   // 一覧を読めなくても、形は作れる (刻印のフォントは自動)
        }
      })();
    }
    return initPromise;
  }

  function cacheGet(k) {
    const v = cache.get(k);
    if (v) { cache.delete(k); cache.set(k, v); }
    return v;
  }
  function cachePut(k, v) {
    cache.set(k, v);
    while (cache.size > cacheMax) cache.delete(cache.keys().next().value);
  }

  /** 1 つの形を作る (キャッシュつき)。失敗は {error: EngineError} で返す (投げない) */
  async function shape(p, key = paramsKey(p)) {
    const hit = cacheGet(key);
    if (hit) return hit;
    let entry;
    try {
      const rf = replaceRetiredFont(p);
      const lg = await legendOptions(registry, rf.p);
      const g = generateKeycap(rf.p, lg.options);
      entry = { parts: g.parts.map(({ name, role, color, mesh }) => ({ name, role, ...(color ? { color } : {}), mesh })), dims: g.dims, notes: [...rf.notes, ...lg.notes, ...g.notes] };
      if (lg.fontFailed) return entry;   // フォントが読めなかった形は覚えない (次に読めたら正しいフォントで作り直す)
    } catch (e) {
      return { error: toEngineError(e) };   // 失敗は覚えない (フォントの読み込みなど、次は通ることがある)
    }
    cachePut(key, entry);
    return entry;
  }

  /** uniq (shapeKey -> params) の形を全部そろえる。ctx.parts (プールで作った分) を先に使う。戻り値 Map(shapeKey -> entry) */
  async function ensureShapes(uniq, ctx = {}) {
    const out = new Map();
    const total = uniq.size;
    let done = 0;
    for (const [k, p] of uniq) {
      if (ctx.cancelled?.()) throw new EngineAborted();
      let entry = ctx.parts?.get?.(k);
      if (entry?.error && !(entry.error instanceof Error)) entry = { error: deserializeError(entry.error) };
      if (!entry) {
        const hit = cache.has(k);
        entry = await shape(p, k);
        if (!hit && total > 1) await yieldNow();   // 取り消しの知らせを受け取れるように
      }
      out.set(k, entry);
      done++;
      ctx.progress?.({ phase: 'shapes', done, total });
    }
    return out;
  }

  const partsOf = (entries) => (params, k) => {
    const e = entries.get(k ?? paramsKey(params));
    if (e.error) throw e.error;
    return e.parts;
  };
  /** 失敗した形があれば、それを使うキーの key_id つきで投げる (プレート・レイアウト・目安は 1 つでも失敗したら作らない) */
  function throwFirstFailure(entries, idsBy) {
    for (const [k, e] of entries) if (e.error) throw new PlateKeyError(idsBy.get(k) ?? [null], e.error);
  }
  const mergedVerts = (parts, p) => meshToThreeArrays(singleMesh(parts, p)).positions;

  function checkKeys(keys, what) {
    if (!Array.isArray(keys) || keys.length === 0) throw new EngineError(400, 'keys が空です');
    if (keys.length > MAX_BATCH_KEYS) throw new EngineError(400, `一度に${what}できるキーは${MAX_BATCH_KEYS}個以下です`);
  }
  function plateSettings(body) {
    try { return normalizePlateSettings(body); } catch (e) { throw new EngineError(422, e.message); }
  }

  // ---- 重い操作: prepare(body) -> { uniq, finish(entries, ctx) } ----
  const heavy = {
    batch(body) {
      checkKeys(body?.keys, '生成');
      const fmt = pick(body, 'format', FORMATS, 'stl');
      const slicer = pick(body, 'slicer', SLICERS, 'generic');
      const layerHeightMm = layerOf(body);
      const ps = normalizeAll(body.keys);
      const items = body.keys.map((k, i) => ({ keyId: k.key_id, params: ps[i] }));
      return {
        uniq: uniqueShapes(ps),
        finish(entries) {
          const get = partsOf(entries);
          const notes = new Set();
          const gen = (p) => {
            const parts = get(p);
            for (const n of entries.get(paramsKey(p)).notes) notes.add(n);
            return fmt === '3mf' ? keycap3mf(parts, p, { slicer, layerHeightMm }) : meshToBinaryStl(singleMesh(parts, p));
          };
          const { zip, errors } = buildBatchZip(items, gen, { ext: fmt, filePrefix: body.file_prefix || '' });
          return { bytes: zip, errors, errors_header: batchErrorsHeader(errors), warnings: [...notes] };
        },
      };
    },

    printLayout(body) {
      checkKeys(body?.keys, '配置');
      const fmt = pick(body, 'format', FORMATS, 'stl');
      const slicer = pick(body, 'slicer', SLICERS, 'generic');
      const layerHeightMm = layerOf(body);
      const ps = normalizeAll(body.keys);
      const pairs = expanded(body.keys, ps);
      return {
        uniq: uniqueShapes(ps),
        finish(entries) {
          throwFirstFailure(entries, idsByShape(pairs));
          const opts = {
            plateWidthMm: body.plate_width_mm ?? 200.0, gapMm: body.gap_mm ?? 2.0, keysPerRow: body.keys_per_row ?? null,
            tiltDeg: body.tilt_deg ?? 0.0, zScale: body.z_scale ?? 1.0, bedYMm: body.plate_depth_mm ?? null,
            bedZMm: body.plate_height_mm ?? null, slicer, layerHeightMm, colorsLimit: body.colors ?? null,
          };
          const get = partsOf(entries);
          const bytes = fmt === '3mf' ? buildPrintLayout3mf(pairs, get, opts)
            : buildPrintLayoutStl(pairs.map(([, p]) => [null, p]), (p, k) => singleParts(get(p, k), p), opts);
          return { bytes };
        },
      };
    },

    platesExport(body) {
      checkKeys(body?.keys, '生成');
      const fmt = pick(body, 'format', FORMATS, 'stl');
      const slicer = pick(body, 'slicer', SLICERS, 'generic');
      const layerHeightMm = layerOf(body);
      const settings = plateSettings(body);
      const ps = normalizeAll(body.keys);
      const pairs = expanded(body.keys, ps);
      planPlates(pairs, settings);   // 入らないキーは、生成の前に分かりやすいエラーにする
      checkColors(pairs, settings);  // 色数の超過も、生成の前に
      return {
        uniq: uniqueShapes(ps),
        finish(entries) {
          throwFirstFailure(entries, idsByShape(pairs));
          const { zip } = exportPlates(pairs, settings, fmt, partsOf(entries), { slicer, layerHeightMm });
          return { bytes: zip };
        },
      };
    },

    recommendTilt(body) {
      let p;
      try { p = normalizeParams(body?.params ?? {}); } catch (e) { throw toEngineError(e); }
      return {
        uniq: uniqueShapes([p]),
        finish(entries) {
          const e = entries.get(paramsKey(p));
          if (e.error) throw e.error;
          return recommendTilt(mergedVerts(e.parts, p));
        },
      };
    },

    estimate(body) {
      let req;
      try { req = normalizeEstimateRequest(body); } catch (e) { throw toEngineError(e); }
      const ps = normalizeAll(req.keys);
      const pairs = expanded(req.keys, ps);
      const s = estimateSettings(req);
      const plan = req.group === 'plates' ? planPlates(pairs, {
        bed_x_mm: req.bed_x_mm, bed_y_mm: req.bed_y_mm, bed_z_mm: req.bed_z_mm, margin_mm: req.margin_mm,
        gap_mm: req.gap_mm, allow_rotate: req.allow_rotate, tilt_deg: s.tilt_deg,
      }) : null;
      return {
        uniq: uniqueShapes(ps),
        finish(entries) {
          throwFirstFailure(entries, idsByShape(pairs));
          const byKey = new Map();   // 形ごとに 1 回だけ計算する
          const ms = pairs.map(([, p]) => {
            const k = paramsKey(p);
            if (!byKey.has(k)) byKey.set(k, shapeMetrics(mergedVerts(entries.get(k).parts, p), s.tilt_deg));
            return byKey.get(k);
          });
          const out = estimatePrint(estimateGroups(ms, req.group, plan), s);
          return { ...out, group: req.group, piece_count: pairs.length };
        },
      };
    },
  };

  async function runHeavy(op, body, ctx) {
    let prep;
    try { prep = heavy[op](body); } catch (e) { throw toEngineError(e); }
    const entries = await ensureShapes(prep.uniq, ctx);
    if (ctx?.cancelled?.()) throw new EngineAborted();
    try { return prep.finish(entries, ctx); } catch (e) {
      if (e instanceof BatchAborted) throw new EngineAborted();
      throw toEngineError(e, op === 'printLayout' ? 'レイアウト生成エラー' : op === 'platesExport' ? 'プレート生成エラー' : 'キャップ生成エラー');
    }
  }

  const ops = {
    async preview(req) {
      let p;
      try { p = normalizeParams(req ?? {}); } catch (e) { throw toEngineError(e); }
      const e = await shape(p);
      if (e.error) throw (e.error.status === 500 ? new EngineError(500, e.error.message.replace(/^キャップ生成エラー/, 'プレビュー生成エラー')) : e.error);
      return {
        legend_mode: p.legend_mode,
        dims: e.dims,
        warnings: [...e.notes],
        parts: e.parts.map((pt) => ({ name: pt.name, role: pt.role, ...(pt.color ? { color: pt.color } : {}), ...meshToThreeArrays(pt.mesh) })),
      };
    },

    async generate(body) {
      const fmt = pick(body, 'format', FORMATS, 'stl');
      const slicer = pick(body, 'slicer', SLICERS, 'generic');
      const layerHeightMm = layerOf(body);
      let p;
      try { p = normalizeParams(body?.params ?? {}); } catch (e) { throw toEngineError(e); }
      const e = await shape(p);
      if (e.error) throw e.error;
      const bytes = fmt === '3mf'
        ? keycap3mf(e.parts, p, { slicer, layerHeightMm })
        : meshToBinaryStl(singleMesh(e.parts, p));
      return { bytes, warnings: [...e.notes], filename: `keycap_${p.width_u}u_h${p.cap_height.toFixed(1)}.${fmt}` };
    },

    platesPlan(body) {
      checkKeys(body?.keys, '配置');
      const settings = plateSettings(body);
      const pairs = expanded(body.keys, normalizeAll(body.keys));
      try { return planPlates(pairs, settings); } catch (e) { throw toEngineError(e); }
    },

    presets() { return structuredClone(PRESETS); },

    fontsList() {
      // url: 画面の見本 (@font-face) 用のファイルの場所 (ver2/ からの相対)。アップロードしたものは null
      const fonts = registry.available().map((f) => {
        const e = registry.entry(f.id);
        const url = e?.delivery === 'bundled' ? `assets/fonts/${e.file}` : null;
        return { ...f, url };
      });
      return { fonts, max_upload_bytes: MAX_UPLOAD_BYTES, upload_enabled: true };
    },
    async fontsAdd(body) {
      try { return await registry.addUserFont(body.bytes, body.filename ?? ''); } catch (e) { throw toEngineError(e); }
    },
    fontsDelete(body) {
      if (!registry.deleteUserFont(body?.id)) throw new EngineError(404, 'アップロードしたフォントではありません');
      // 消したフォントで作った形はキャッシュから外す
      for (const [k] of cache) if (k.includes(JSON.stringify(body.id))) cache.delete(k);
      return { deleted: body.id };
    },

    /** プールで並列に作るとき: 1 つの形の部品 (メッシュの写し) */
    async genShape(body) {
      let p;
      try { p = normalizeParams(body?.params ?? {}); } catch (e) { return { key: body?.key, entry: { error: serializeError(e) } }; }
      const e = await shape(p, body?.key ?? paramsKey(p));
      return { key: body?.key ?? paramsKey(p), entry: e.error ? { error: serializeError(e.error) } : cloneEntry(e) };
    },

    /** 画像の刻印: 画像を読み、縮めて、パレットを提案する (image-api.js) */
    imageSuggest(body) { return imageSuggest(body); },
    /** 画像の刻印: 色の割り当てと、色ごとの輪郭 (mm) (image-api.js) */
    async imageRegions(body) {
      let p;
      try { p = normalizeParams(body?.params ?? body ?? {}); } catch (e) { throw toEngineError(e); }
      const rf = replaceRetiredFont(p);
      const lg = await legendOptions(registry, rf.p);
      const res = imageRegions(rf.p, registry);
      if (rf.notes.length || lg.notes.length) res.notes = [...rf.notes, ...lg.notes, ...res.notes];
      return res;
    },

    /** 重い操作に要る形の一覧 [{key, params}] (検査で落ちるならここで投げる) */
    shapes({ op, body }) {
      if (!heavy[op]) throw new EngineError(400, `重い操作ではありません: ${op}`);
      let prep;
      try { prep = heavy[op](body); } catch (e) { throw toEngineError(e); }
      return [...prep.uniq].map(([key, params]) => ({ key, params }));
    },
  };

  /** 操作を呼ぶ。ctx = {progress(info), cancelled() -> bool, parts: Map(shapeKey -> entry)} */
  async function call(op, body, ctx = {}) {
    await init();
    if (heavy[op]) return runHeavy(op, body, ctx);
    const f = ops[op];
    if (!f) throw new EngineError(400, `知らない操作です: ${op}`);
    try { return await f(body, ctx); } catch (e) { throw toEngineError(e); }
  }

  return {
    init, call,
    get registry() { return registry; },
    /** テスト用: キャッシュの大きさ */
    cacheSize: () => cache.size,
    clearCache: () => cache.clear(),
  };
}
