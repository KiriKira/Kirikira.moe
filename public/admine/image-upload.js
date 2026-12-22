/**
 * Images in the CMS editor go to S.EE instead of the git repository.
 *
 * Sveltia CMS has no S.EE storage and no API for adding one, so this catches image files
 * pasted or dropped into a post's body before Sveltia sees them (plus the "图片" button in the
 * admin bar, for phones), shrinks them, uploads them through /admine/api/upload
 * (src/lib/see-upload.ts holds the API key), and then hands the editor an ordinary paste of
 * <img> tags. Sveltia turns those into `![](url)` lines; several at once land on consecutive
 * lines, which the site shows as a gallery (src/lib/markdown/media.mjs).
 *
 * Everything else (videos, SVG, pasted text, images inside other fields) is left to Sveltia.
 */
(() => {
  const ENDPOINT = '/admine/api/upload';
  // Same limits as `transformations` in config.yml.
  const MAX_SIDE = 2400;
  const QUALITY = 0.85;
  const PARALLEL = 3;
  // May be animated, and are already compact: uploaded as they are.
  const KEEP = new Set(['image/gif', 'image/webp', 'image/avif']);
  // The body field: Lexical's rich editor, or a <textarea> in "Edit in Markdown" mode.
  const FIELD = '[data-field-type="markdown"]';
  const EDITOR = `${FIELD} .lexical-root, ${FIELD} textarea[id$="-plain-text"]`;

  const box = document.getElementById('kiri-upload');
  const text = box.querySelector('[role="status"]');
  const button = document.getElementById('kiri-pick-image');
  const picker = document.getElementById('kiri-image-files');

  // ---- Which editor, and where in it ----

  /** The body editor an event happened in; null inside the fields of an embedded component. */
  function editorAt(target) {
    const el = target instanceof Element ? target : target?.parentElement;
    const editor = el?.closest(EDITOR);
    if (!editor) return null;
    return editor.tagName === 'TEXTAREA' || el.closest('[contenteditable]') === editor ? editor : null;
  }

  // Lexical forgets the caret when focus leaves the editor, so remember it ourselves.
  let last = null; // { editor, node, offset }
  document.addEventListener('selectionchange', () => {
    const { anchorNode: node, anchorOffset: offset } = document.getSelection();
    const editor = node && editorAt(node);
    if (editor && editor.tagName !== 'TEXTAREA') last = { editor, node, offset };
  });

  const visible = (el) => el.isConnected && el.getClientRects().length > 0;
  /** The editor for the button: the one used last, else the first on screen. */
  const currentEditor = () =>
    last && visible(last.editor) ? last.editor : [...document.querySelectorAll(EDITOR)].find(visible);

  function restoreCaret(editor) {
    const selection = document.getSelection();
    if (document.activeElement === editor && editor.contains(selection.anchorNode)) return;
    const caret = last?.editor === editor && editor.contains(last.node) ? last : null;
    editor.focus();
    if (caret) selection.collapse(caret.node, Math.min(caret.offset, caret.node.textContent.length));
    else {
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
    }
  }

  /** Time for Lexical to act on what we did to its DOM (`selectionchange`, key presses). */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  const DECORATOR = '[data-lexical-decorator]'; // an embedded image, video…

  /** The top-level block (paragraph, list…) the caret is in, and what it holds. */
  function caretBlock(editor) {
    const { anchorNode, anchorOffset } = document.getSelection();
    const block =
      anchorNode === editor
        ? editor.children[Math.max(0, anchorOffset - 1)]
        : [...editor.children].find((child) => child.contains(anchorNode));
    if (!block) return { block: null, kind: 'empty' };
    const copy = block.cloneNode(true);
    const embeds = copy.querySelectorAll(DECORATOR);
    for (const embed of embeds) embed.remove();
    const plain = block.tagName === 'P' && !copy.textContent.trim();
    return { block, kind: !plain ? 'text' : embeds.length ? 'images' : 'empty' };
  }

  /**
   * The site only lays images out as figures when they have a paragraph of their own. So: after
   * text, start a new paragraph below it (never splitting the sentence); after images, continue
   * on the next line, so pasting one after another builds a gallery.
   * Returns whether the images continue such a gallery.
   */
  async function makeRoom(editor) {
    // Several presses to leave a list, a quote or a code block.
    for (let presses = 0; presses < 6; presses++) {
      const { block, kind } = caretBlock(editor);
      if (kind === 'empty') return false;
      if (presses === 0) {
        const selection = document.getSelection();
        selection.selectAllChildren(block);
        selection.collapseToEnd();
        await settle();
      }
      if (kind === 'images') return true;
      const enter = { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true };
      editor.dispatchEvent(new KeyboardEvent('keydown', enter));
      await settle();
    }
    return false;
  }

  /** Put the images at the caret. False if the editor is gone or didn't take them. */
  async function insert(editor, urls) {
    if (!visible(editor)) return false;
    if (editor.tagName === 'TEXTAREA') {
      const before = editor.value.slice(0, editor.selectionStart);
      const after = editor.value.slice(editor.selectionEnd);
      const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      const tail = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
      editor.setRangeText(lead + markdown(urls) + tail, editor.selectionStart, editor.selectionEnd, 'end');
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      return true;
    }

    const focused = document.activeElement;
    restoreCaret(editor);
    await settle();
    const continues = await makeRoom(editor);
    const data = new DataTransfer();
    const html = urls.map((url) => {
      const img = document.createElement('img');
      img.setAttribute('src', url);
      img.alt = '';
      return img.outerHTML;
    });
    data.setData('text/html', (continues ? '<br>' : '') + html.join('<br>'));
    const paste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    // Sveltia moves the focus to the new image's form. Let it, then give the focus back: to the
    // text after the image, or to the field the author went on to while the upload ran.
    const focusMoved = new Promise((resolve) => {
      editor.addEventListener('focusin', (event) => event.target !== editor && resolve(), { once: true });
      setTimeout(resolve, 300);
    });
    editor.dispatchEvent(paste);
    await focusMoved;
    await settle();
    const elsewhere = focused?.matches('input, textarea, [contenteditable="true"]') && !editor.contains(focused);
    (elsewhere ? focused : editor).focus();
    return paste.defaultPrevented; // Lexical claims the events it handles
  }

  const markdown = (urls) => urls.map((url) => `![](${url})`).join('\n');

  // ---- Shrinking and uploading ----

  const toBlob = (canvas, type) => new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));

  /** WebP, at most 2400px. Re-encoding also drops the photo's EXIF data (GPS position). */
  async function shrink(file) {
    if (KEEP.has(file.type)) return file;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('浏览器读不了这种图片，请先转成 JPEG 或 PNG');
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    let blob = await toBlob(canvas, 'image/webp');
    // Safari can't encode WebP and silently answers with PNG, which is huge for photos.
    if (blob?.type === 'image/png' && file.type !== 'image/png') blob = await toBlob(canvas, 'image/jpeg');
    if (!blob) throw new Error('图片太大，浏览器处理不了');
    return blob;
  }

  /** ASCII only: the name becomes part of the image's address. */
  function fileName(file, blob) {
    const base = file.name.replace(/\.[^.]*$/, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
    return `${base.slice(0, 60) || 'image'}.${blob.type.split('/')[1].replace('jpeg', 'jpg')}`;
  }

  async function upload(file) {
    const blob = await shrink(file);
    const form = new FormData();
    form.append('file', blob, fileName(file, blob));
    let res;
    try {
      res = await fetch(ENDPOINT, { method: 'POST', body: form, redirect: 'manual' });
    } catch {
      throw new Error('网络断开了');
    }
    // An expired Cloudflare Access session answers with a redirect to its login page.
    if (res.type === 'opaqueredirect' || res.status === 403 || res.status === 404) {
      throw new Error('登录已过期，请先保存文章，再刷新页面重新登录');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.url) throw new Error(body?.error ?? `上传失败（HTTP ${res.status}）`);
    return body.url;
  }

  // ---- Status message ----

  let running = 0;
  let hideTimer = 0;
  function show(message, { error = false, hideAfter = 0 } = {}) {
    clearTimeout(hideTimer);
    if (!box.matches(':popover-open')) box.showPopover();
    box.classList.toggle('is-error', error);
    text.textContent = message;
    if (hideAfter) hideTimer = setTimeout(() => box.hidePopover(), hideAfter);
  }

  // ---- The whole trip ----

  async function uploadInto(editor, files) {
    const results = new Array(files.length);
    let next = 0;
    let done = 0;
    const progress = () => show(`正在上传图片到 s.ee… ${done}/${files.length}`);
    running++;
    progress();
    const worker = async () => {
      while (next < files.length) {
        const i = next++;
        try {
          results[i] = { url: await upload(files[i]) };
        } catch (err) {
          results[i] = { error: `${files[i].name}：${err.message}` };
        }
        done++;
        progress();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, files.length) }, worker));
    running--;

    const urls = results.flatMap((r) => r.url ?? []);
    const errors = results.flatMap((r) => r.error ?? []);
    const inserted = !urls.length || (await insert(editor, urls));
    const lines = [];
    if (!inserted) lines.push('图片传好了，但没能插入文章，请手动复制：', markdown(urls));
    if (errors.length) lines.push(`${errors.length} 张没有上传成功：`, ...errors);
    if (lines.length) show(lines.join('\n'), { error: true });
    else show(`已插入 ${urls.length} 张图片`, { hideAfter: 3000 });
  }

  // ---- Paste, drop, button ----

  const isImage = (file) => file.type.startsWith('image/') && file.type !== 'image/svg+xml';

  /** The files, when they are all images and come without text (Word and Excel add a picture of the text). */
  function imagesIn(data) {
    const files = [...(data?.files ?? [])];
    if (!files.length || !files.every(isImage) || data.getData('text/plain').trim()) return null;
    const html = data.getData('text/html');
    if (html && new DOMParser().parseFromString(html, 'text/html').body.textContent.trim()) return null;
    return files;
  }

  // On window, capturing: runs before any handler of Sveltia's.
  window.addEventListener(
    'paste',
    (event) => {
      const editor = editorAt(event.target);
      const files = editor && imagesIn(event.clipboardData);
      if (!files) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      uploadInto(editor, files);
    },
    true,
  );

  const dragsFiles = (event) => event.dataTransfer?.types.includes('Files');
  window.addEventListener(
    'dragover',
    (event) => {
      if (dragsFiles(event) && editorAt(event.target)) event.preventDefault(); // allow the drop
    },
    true,
  );
  window.addEventListener(
    'drop',
    (event) => {
      const editor = dragsFiles(event) && editorAt(event.target);
      if (!editor) return;
      const files = [...event.dataTransfer.files];
      if (!files.length || !files.every(isImage)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (editor.tagName !== 'TEXTAREA') {
        // Insert where the image was dropped.
        const point = document.caretPositionFromPoint?.(event.clientX, event.clientY);
        const range = point ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
        const node = point?.offsetNode ?? range?.startContainer;
        editor.focus();
        if (node && editorAt(node) === editor) {
          document.getSelection().collapse(node, point?.offset ?? range.startOffset);
        }
      }
      uploadInto(editor, files);
    },
    true,
  );

  let target = null;
  button.addEventListener('click', () => {
    target = currentEditor();
    if (target) picker.click();
    else show('先打开一篇文章，再插入图片', { hideAfter: 4000 });
  });
  picker.addEventListener('change', () => {
    const files = [...picker.files];
    picker.value = '';
    if (files.length) uploadInto(target, files);
  });

  // Leaving now would lose the images still on their way.
  window.addEventListener('beforeunload', (event) => {
    if (running) event.preventDefault();
  });
})();
