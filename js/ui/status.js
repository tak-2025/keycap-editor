/** 画面下部のステータス表示。 */
export function setStatus(msg, cls = '') {
  const el = document.getElementById('generate-status');
  el.textContent = msg;
  el.title = msg;   // 1 行に収まらない文 (作れなかったキーと直し方など) も、指すと全文が見える
  el.className = cls;
}
