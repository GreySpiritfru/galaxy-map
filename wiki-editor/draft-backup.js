const $ = id => document.getElementById(id);
const limit = 512 * 1024;
const format = 'phenome-draft';

export function isDraftObject(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

export function draftBackup({snapshot, prepare, dirty}) {
  const panel = $('draft-backup');
  const message = $('draft-status');
  const file = $('draft-file');
  const paste = $('draft-text');
  const show = text => { message.textContent = text; };

  function encode() {
    const savedAt = new Date().toISOString();
    const data = snapshot();
    const raw = JSON.stringify({format, version: 1, savedAt, ...data}, null, 2);
    const blob = new Blob([raw], {type: 'application/json'});
    if (blob.size > limit) throw Error('Черновик больше 512 КБ.');
    const id = (data.character || data.article || 'new').replace(/[^\w.-]/g, '-');
    return {raw, blob, name: `draft-${id}-${savedAt.slice(0, 10)}.json`};
  }

  function restore(raw) {
    if ($('form').hidden || $('form').inert) throw Error('Дождись завершения текущего действия и повтори.');
    if (new Blob([raw]).size > limit) throw Error('Черновик больше 512 КБ.');
    let data;
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw Error('Не удалось прочитать JSON черновика.'); }
    if (!isDraftObject(data) || data.format !== format || data.version !== 1 ||
        !['sheet', 'article'].includes(data.kind)) {
      throw Error('Нужен файл резервной копии Фенома версии 1.');
    }
    const apply = prepare(data);
    if (dirty() && !confirm('Заменить текущие правки черновиком из файла?')) {
      show('Восстановление отменено.');
      return;
    }
    show(apply());
    paste.value = '';
    $('draft-paste-row').hidden = true;
  }

  function handle(action) {
    return async () => {
      if (panel.inert) return;
      panel.inert = true;
      try { await action(); }
      catch (e) { show(e.message); }
      finally { panel.inert = false; }
    };
  }

  $('draft-download').onclick = handle(() => {
    const {blob, name} = encode();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    try { link.click(); }
    finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    show('Если файл не появился в загрузках, нажми «Скопировать черновик».');
  });

  function showText(value, caption) {
    $('draft-paste-row').hidden = false;
    paste.value = value;
    show(caption);
    // The panel is inert while the clipboard operation is pending.
    requestAnimationFrame(() => { paste.focus(); paste.select(); });
  }

  $('draft-copy').onclick = handle(async () => {
    const {raw} = encode();
    try { await navigator.clipboard.writeText(raw); }
    catch {
      const field = document.createElement('textarea');
      field.style.cssText = 'position:fixed;left:0;top:0;opacity:0';
      field.value = raw;
      document.body.append(field);
      let copied;
      try { field.select(); copied = document.execCommand('copy'); }
      catch { copied = false; }
      finally { field.remove(); }
      if (!copied) {
        showText(raw, 'Буфер недоступен. Скопируй выделенный текст вручную.');
        return;
      }
    }
    show('Черновик скопирован в буфер.');
  });
  $('draft-open').onclick = () => { file.value = ''; file.click(); };
  file.onchange = handle(async () => {
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > limit) throw Error('Файл черновика больше 512 КБ.');
    restore(await selected.text());
  });
  $('draft-paste').onclick = handle(async () => {
    let raw;
    try { raw = await navigator.clipboard.readText(); }
    catch { /* The user can paste into the field when the WebView blocks access. */ }
    if (!raw) {
      showText(paste.value, 'Вставь текст черновика в поле и нажми «Восстановить из текста».');
      return;
    }
    restore(raw);
  });
  $('draft-restore-text').onclick = handle(() => restore(paste.value));
}
