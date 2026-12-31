'use strict';
for (const b of document.querySelectorAll('button[data-file]')) {
  const label = b.textContent;
  let text = fetch(b.dataset.file).then((r) => { if (!r.ok) throw r; return r.text(); });
  text.catch(() => {});
  b.onclick = async () => {
    try {
      await navigator.clipboard.writeText(await text);
      b.textContent = 'تم النسخ';
    } catch {
      location.href = b.dataset.file;
    }
    setTimeout(() => { b.textContent = label; }, 2500);
  };
}
