/**
 * アップロードしたフォント (TTF / OTF) を、このブラウザの中 (IndexedDB) に残す。サーバーには送らない。
 * 次に開いたとき、ensureUserFonts() がエンジン (全部の Worker) に入れ直すので、プロジェクトの legend_font (u_...) がそのまま使える。
 * プロジェクト JSON の保存時にも、プロジェクト内で使っているユーザーフォント (user_fonts) を埋め込み、開いたときに復元する。
 * IndexedDB が使えない環境 (プライベートモードなど) では、開いている間だけ使える (保存しない)。
 */
import { cad } from './api.js';
import { bytesToBase64, base64ToBytes } from '../engine/domain/legend-image.js';
import { USER_ID_RE } from '../engine/geometry/font.js';

const DB = 'keycap-user-fonts';
const STORE = 'fonts';

function openDb() {
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

const bytesById = new Map();   // id -> Uint8Array (見本の @font-face・プロジェクト保存用)
const metaById = new Map();    // id -> { id, filename, name }

/** 保存してあるフォントを読み、エンジンに入れる (1 回だけ)。失敗しても投げない */
let restored = null;
export function ensureUserFonts() {
  if (!restored) {
    restored = (async () => {
      let rows = [];
      try { rows = (await tx('readonly', (s) => s.getAll())) ?? []; } catch { return; }
      for (const row of rows) {
        try {
          const bytes = new Uint8Array(row.bytes);
          const info = await cad().addFont(bytes, row.filename ?? '');
          bytesById.set(info.id, bytes);
          metaById.set(info.id, { id: info.id, filename: row.filename ?? '', name: info.name ?? '' });
        } catch { /* 読めなくなったものは飛ばす */ }
      }
    })();
  }
  return restored;
}

/** バイト列のフォントをエンジンと IndexedDB に登録する */
export async function registerUserFontBytes(bytes, filename = '') {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const info = await cad().addFont(u8, filename);
  bytesById.set(info.id, u8);
  metaById.set(info.id, { id: info.id, filename, name: info.name ?? '' });
  try { await tx('readwrite', (s) => s.put({ id: info.id, filename, bytes: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) })); } catch { /* 保存できなくても、開いている間は使える */ }
  return info;
}

/** File を足す。戻り値はエンジンの返事 {id, name, ...}。エラー (形式・大きさ) は message を画面に出す */
export async function addUserFont(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return registerUserFontBytes(bytes, file.name);
}

export async function deleteUserFont(id) {
  const r = await cad().deleteFont(id);
  bytesById.delete(id);
  metaById.delete(id);
  try { await tx('readwrite', (s) => s.delete(id)); } catch { /* 保存していなかった */ }
  return r;
}

/** 見本 (@font-face) 用のフォントのバイト列 (アップロードしたものだけ。ないときは null) */
export function userFontBytes(id) {
  return bytesById.get(id) ?? null;
}

/**
 * プロジェクト JSON に埋め込むユーザーフォントの一覧を作る (そのプロジェクトで使っている u_... のみ)。
 * [{ id, filename, name, data (base64) }]
 */
export function exportUsedUserFonts(keyParams = [], params = null) {
  const used = new Set();
  for (const p of keyParams) {
    if (p?.legend_font && USER_ID_RE.test(p.legend_font)) used.add(p.legend_font);
  }
  if (params?.legend_font && USER_ID_RE.test(params.legend_font)) used.add(params.legend_font);
  const out = [];
  for (const id of used) {
    const bytes = bytesById.get(id);
    if (!bytes) continue;
    const meta = metaById.get(id);
    out.push({
      id,
      filename: meta?.filename || `${id}.ttf`,
      ...(meta?.name ? { name: meta.name } : {}),
      data: bytesToBase64(bytes),
    });
  }
  return out;
}

/**
 * プロジェクト JSON に埋め込まれていた user_fonts を復元してエンジン・IndexedDB に登録する。
 */
export async function restoreEmbeddedUserFonts(userFonts) {
  await ensureUserFonts();
  if (!Array.isArray(userFonts) || userFonts.length === 0) return [];
  const added = [];
  for (const uf of userFonts) {
    if (!uf || typeof uf.data !== 'string') continue;
    if (uf.id && bytesById.has(uf.id)) continue;
    try {
      const bytes = base64ToBytes(uf.data);
      const info = await registerUserFontBytes(bytes, uf.filename ?? '');
      added.push(info);
    } catch { /* 壊れたフォントは飛ばす */ }
  }
  return added;
}
