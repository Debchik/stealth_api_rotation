// Part of tests/smoke/notepad.cjs. Exercise browser hit testing and pointer capture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dialog, nativeImage } = require('electron');
const { setTimeout: delay } = require('node:timers/promises');

// Exercise the browser's image paste path without reading or changing the system clipboard.
async function pasteScreenshot() {
  const { document, DataTransfer, ClipboardEvent } = globalThis;
  const image = document.createElement('canvas');
  image.width = 1560;
  image.height = 840;
  const c = image.getContext('2d');
  c.scale(3, 3);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 520, 280);
  c.fillStyle = '#f2f4fc';
  c.fillRect(0, 0, 520, 34);
  for (const [i, color] of ['#ee7369', '#ecb753', '#60c389'].entries()) {
    c.beginPath();
    c.fillStyle = color;
    c.arc(17 + 15 * i, 17, 4.5, 0, 2 * Math.PI);
    c.fill();
  }
  c.fillStyle = '#687493';
  c.font = '12px Helvetica';
  c.fillText('Проекты   /   Обновление приложения', 151, 21);
  c.fillStyle = '#182543';
  c.font = 'bold 22px Helvetica';
  c.fillText('План релиза', 28, 79);
  for (const [i, text] of ['Обновить макеты', 'Проверить оплату', 'Опубликовать сборку'].entries()) {
    const y = 126 + i * 58;
    c.fillStyle = '#e9ecf4';
    c.fillRect(28, y - 28, 464, 1);
    c.fillStyle = ['#238765', '#6852cd', '#78829a'][i];
    c.beginPath();
    c.arc(36, y, 5, 0, 2 * Math.PI);
    c.fill();
    c.font = '500 14px Helvetica';
    c.fillText(['Готово', 'На проверке', 'В очереди'][i], 388, y + 5);
    c.fillStyle = '#182543';
    c.font = '16px Helvetica';
    c.fillText(text, 54, y + 5);
  }
  const data = new DataTransfer();
  const blob = await new Promise(resolve => image.toBlob(resolve));
  data.items.add(new File([blob], 'Screenshot.png', { type: blob.type }));
  const paste = () => new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
  return document.querySelector('#name').dispatchEvent(paste()) && !document.querySelector('#sheet').dispatchEvent(paste());
}

module.exports = async function canvasSmoke({ fixture, editor, toggle, write, wait, notesWindow, capture, root, escape }) {
  const session = fixture.sessions.active();
  await toggle();
  await wait(() => editor("!!active?.editor"), 'empty editor');
  const win = notesWindow();
  win.setSize(592, 544);
  await wait(() => editor('innerWidth === 592'), 'canvas width');
  await editor("document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', ctrlKey: true, shiftKey: true }))");
  await wait(() => editor("!!active?.view && !!$('sheet').clientHeight"), 'canvas');
  await write("$('name')", 'Схема запуска');
  await wait(() => session.noteFiles?.[0]?.name === 'Схема запуска', 'canvas autosave');
  const tool = id => editor("document.querySelector('[data-tool=" + id + "]').click()");
  const color = i => editor("$('inks').children[" + i + "].click()");
  const stroke = async (...points) => {
    const top = await editor("Math.round($('sheet').getBoundingClientRect().top)");
    const mouse = (type, [x, y]) => win.webContents.sendInputEvent({
      type, x, y: y + top, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [],
    });
    mouse('mouseDown', points[0]);
    for (const point of points.slice(1)) {
      mouse('mouseMove', point);
      if (points.length > 2) await delay(22);
    }
    mouse('mouseUp', points.at(-1));
    await delay(45);
  };
  const caption = async (x, y, label) => {
    await tool('text');
    await color(0);
    await stroke([x, y]);
    await wait(() => editor("!$('canvas-label').hidden"), 'text tool');
    await write("$('canvas-label')", label);
    await editor("$('canvas-label').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))");
  };
  const shapes = () => editor('active.shapes');
  await tool('rect');
  await color(1);
  await editor("$('draw-fill').click()");
  await stroke([46, 117], [180, 191]);
  assert.equal((await shapes())[0]?.tool, 'rect');
  await color(5);
  await stroke([394, 117], [535, 191]);
  await tool('ellipse');
  await color(2);
  await stroke([230, 105], [350, 203]);
  await tool('arrow');
  await color(0);
  await stroke([189, 154], [220, 154]);
  await stroke([359, 154], [385, 154]);
  await caption(84, 146, 'Идея');
  await caption(264, 146, 'Тест');
  await caption(430, 146, 'Запуск');
  await editor("$('weights').children[1].click()");
  await caption(41, 28, 'План встречи');
  await tool('pen');
  await color(1);
  await stroke([44, 66], [89, 62], [116, 62], [151, 59], [188, 63], [205, 64]);
  await editor("$('weights').children[0].click()");
  await caption(81, 260, 'Согласовать сроки');
  await tool('marker');
  await color(4);
  await stroke([80, 275], [145, 271], [202, 273], [244, 270]);
  await tool('pen');
  await color(5);
  await stroke([44, 267], [52, 278], [63, 260], [70, 252]);
  await capture(win, 'canvas');
  assert.deepEqual((await shapes()).map(item => item.tool), [
    'rect', 'rect', 'ellipse', 'arrow', 'arrow', 'text', 'text', 'text', 'text', 'pen', 'text', 'marker', 'pen',
  ]);
  await wait(() => editor("statusKey === 'Saved'"), 'all strokes');
  assert.deepEqual(session.noteFiles[0].shapes, await shapes());
  await tool('select');
  await stroke([56, 121], [66, 131]);
  assert.deepEqual((await shapes())[0].points, [56, 127, 190, 201]);
  await stroke([190, 201], [200, 202]);
  assert.deepEqual((await shapes())[0].points, [56, 127, 200, 202]);
  await editor("$('draw-undo').click(); $('draw-undo').click()");
  assert.deepEqual((await shapes())[0].points, [46, 117, 180, 191]);
  await tool('eraser');
  await stroke([46, 267]);
  assert.equal((await shapes()).length, 12);
  await editor("$('draw-undo').click(); $('draw-redo').click(); $('draw-undo').click()");
  assert.equal((await shapes()).length, 13);
  await tool('hand');
  await stroke([88, 98], [234, 105]);
  await editor("$('larger').click()");
  assert.ok(await editor('active.view.scale > 1 && active.view.x !== 0'));
  const original = await shapes();
  for (const extension of ['png', 'svg']) {
    const name = 'Схема запуска.' + extension;
    const target = path.join(root, name);
    dialog.showSaveDialog = async (owner, options) => {
      assert.equal(options.defaultPath, name);
      return { filePath: target };
    };
    const button = extension === 'png' ? "$('export')" : "$('export-svg')";
    // The file can appear before the renderer re-enables export after the IPC reply.
    await wait(() => editor(`!${button}.disabled`), extension + ' export ready');
    await editor(`${button}.click()`);
    await wait(() => fs.existsSync(target), extension);
    if (extension === 'svg') assert.ok(fs.readFileSync(target, 'utf8').includes('Согласовать сроки'));
    else assert.ok(nativeImage.createFromPath(target).getSize().width > 970);
  }
  await editor("$('new').click()");
  assert.equal(await editor("active.format"), 'txt');
  assert.ok(await editor("$('copy-canvas').hidden"));
  await editor("$('new-canvas').click()");
  assert.deepEqual(await shapes(), []);
  // Capture real ClipboardItems in memory so the test leaves the OS clipboard intact.
  await editor(`(() => {
    window.copies = [];
    navigator.clipboard.write = async ([item]) => {
      const copy = {};
      window.copies.push(copy);
      const png = await item.getType('image/png');
      copy.png = new Uint8Array(await png.arrayBuffer());
      // Record the temporary feedback before the editor restores the save status.
      const status = $('status');
      const observer = new MutationObserver(() => {
        if ($('copy-canvas').disabled) return;
        copy.status = status.textContent;
        observer.disconnect();
      });
      observer.observe(status, { childList: true });
    };
    window.pressCopy = target => $(target).dispatchEvent(new KeyboardEvent('keydown', {
      code: 'KeyC', metaKey: true, bubbles: true, cancelable: true,
    }));
  })()`);
  async function copiedPng(index, action) {
    await wait(() => editor(`copies.length > ${index}`), action);
    // Chromium can defer canvas.toBlob for over six seconds in a hidden window.
    await wait(() => editor(`!!copies[${index}].png`), action + ' PNG encoding', 12000);
    await wait(() => editor(`copies[${index}].status !== undefined`), action + ' feedback');
    assert.equal(await editor('copies.length'), index + 1);
    const copy = await editor(`copies[${index}]`);
    assert.equal(copy.status, 'Скопировано');
    return Buffer.from(copy.png);
  }
  assert.ok(await editor("$('copy-canvas').disabled && !pressCopy('sheet') && !copies.length"));
  await write("$('name')", 'Разбор');
  await capture(win, 'paste');
  assert.ok(await editor(`(${pasteScreenshot})()`));
  await wait(() => session.noteFiles[2]?.shapes?.length === 1, 'paste screenshot');
  const [image] = await shapes();
  assert.equal(image.tool, 'image');
  const [x, y, right, bottom] = image.points;
  const scale = (right - x) / 520;
  const at = (u, v) => [Math.round(x + u * scale), Math.round(y + v * scale)];
  assert.ok(Math.abs(bottom - y - 280 * scale) < .001);
  await wait(() => editor("$('paste-hint').hidden"), 'render pasted screenshot');
  assert.equal(await editor('active.view.tool'), 'pen');
  await editor("$('draw-undo').click()");
  assert.deepEqual(await shapes(), []);
  await editor("$('draw-redo').click()");
  await tool('select');
  await stroke(at(32, 70));
  await stroke(at(520, 280), at(450, 204));
  const resized = (await shapes())[0].points;
  assert.ok(resized[2] < right && Math.abs((resized[2] - x) / (resized[3] - y) - 520 / 280) < .001);
  await editor("$('draw-delete').click()");
  assert.deepEqual(await shapes(), []);
  await editor("$('draw-undo').click(); $('draw-undo').click()");
  await tool('eraser');
  await stroke(at(60, 190));
  assert.deepEqual(await shapes(), [image]);
  await tool('pen');
  await stroke(at(50, 90), at(90, 86), at(180, 90));
  assert.equal((await shapes())[1].tool, 'pen');
  await tool('eraser');
  await stroke(at(90, 88), at(112, 88));
  assert.deepEqual(await shapes(), [image]);
  await tool('marker');
  await color(4);
  await editor("$('weights').children[1].click()");
  await stroke(at(53, 185), at(118, 182), at(188, 185));
  await tool('ellipse');
  await color(3);
  await editor("$('weights').children[0].click()");
  await stroke(at(371, 163), at(490, 204));
  await tool('arrow');
  await stroke(at(272, 152), at(361, 181));
  await capture(win, 'screenshot');
  const annotated = await shapes();
  assert.deepEqual(annotated.map(shape => shape.tool), ['image', 'marker', 'ellipse', 'arrow']);
  assert.ok(await editor(`(${pasteScreenshot})()`));
  await wait(() => session.noteFiles[2].shapes.length === 5, 'second screenshot');
  assert.deepEqual((await shapes()).map(item => item.tool), ['image', 'image', 'marker', 'ellipse', 'arrow']);
  await editor("$('draw-undo').click()");
  assert.deepEqual(await shapes(), annotated);
  assert.ok(await editor("pressCopy('name') && pressCopy('canvas-label') && !copies.length"));
  await tool('select');
  await stroke(at(32, 70));
  await editor("$('larger').click(); $('larger').click()");
  assert.ok(await editor("active.view.selected === 0 && document.activeElement === $('sheet')"));
  for (const type of ['keyDown', 'keyUp']) {
    win.webContents.sendInputEvent({ type, keyCode: 'C', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] });
  }
  const png = await copiedPng(0, 'copy shortcut');
  const copied = nativeImage.createFromBuffer(png);
  assert.deepEqual(copied.getSize(), { width: 1560, height: 840 });
  const pixels = copied.toBitmap();
  assert.ok(pixels.includes(Buffer.from([67, 37, 24, 255])), 'screenshot text');
  assert.ok(pixels.includes(Buffer.from([86, 62, 208, 255])), 'red annotations');
  assert.ok(!pixels.includes(Buffer.from([238, 130, 102, 255])), 'no selection border');
  assert.equal(session.attachments.length, 0);
  await editor("$('fit').click(); document.querySelector('[data-tool=arrow]').click(); $('copy-canvas').click()");
  assert.deepEqual(await copiedPng(1, 'copy button'), png);
  await capture(win, 'copied');
  const panel = js => fixture.windows.state.win.webContents.executeJavaScript(js);
  await wait(() => panel("!$('image').disabled"), 'chat ready for paste');
  assert.equal(await panel('state.session.id'), session.id);
  await panel(`(() => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob('${png.toString('base64')}'), c => c.charCodeAt(0));
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    $('question').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  // The attachment is added after local OCR, which may need to start up.
  await wait(() => session.attachments.length === 1, 'paste copied image into chat', 45000);
  await wait(() => panel("!!document.querySelector('.attachment-chip')"), 'pasted image in draft');
  assert.equal(session.attachments[0].name, 'image.png');
  assert.ok(nativeImage.createFromPath(session.attachments[0].path).toBitmap().includes(Buffer.from([86, 62, 208, 255])));
  assert.equal(session.messages.length, 0);
  assert.deepEqual(await shapes(), annotated);
  for (const ext of ['png', 'svg']) {
    const target = path.join(root, 'capture.' + ext);
    dialog.showSaveDialog = async () => ({ filePath: target });
    await wait(() => editor("!$('export').disabled"), 'screenshot export ready');
    await editor(`$('${ext === 'png' ? 'export' : 'export-svg'}').click()`);
    await wait(() => fs.existsSync(target), 'annotated ' + ext);
    if (ext === 'svg') assert.match(fs.readFileSync(target, 'utf8'), /<image .*data:image\/png;base64,iVBOR.*<path /);
    else {
      const picture = nativeImage.createFromPath(target);
      assert.ok(picture.getSize().width >= 1560);
      assert.ok(picture.toBitmap().includes(Buffer.from([67, 37, 24, 255])));
    }
  }
  await editor("tabs.firstElementChild.click()");
  assert.deepEqual(await shapes(), original);
  escape();
  await wait(() => !win.isVisible(), 'hide canvas');
  await toggle();
  assert.ok(await editor('active.view.scale > 1'));
  await editor("$('fit').click(); $('duplicate').click(); $('delete').click(); $('remove').click(); tabs.firstElementChild.click()");
  assert.deepEqual(await shapes(), original);
  await wait(() => session.noteIndex === 0 && session.noteFiles.length === 3, 'canvas selection');
  win.close();
  await wait(() => !notesWindow(), 'close canvas');
  const history = js => fixture.windows.state.dashboard.webContents.executeJavaScript(js);
  fixture.windows.state.dashboard.show();
  fixture.settings.state.preferences.theme = 'dark';
  fixture.windows.applyTheme();
  fixture.presentation.update();
  await wait(() => history('state.sessions.some(chat => chat.noteCount === 3)'), 'canvas in History');
  await history("showPage('history'); $('history-search').value = 'Согласовать сроки'; $('history-search').oninput()");
  await wait(() => history("!!document.querySelector('[data-history-notes]') && $('history-list').textContent.includes('Согласовать сроки')"), 'canvas text in History');
  await history("document.querySelector('[data-history-notes]').click()");
  await wait(() => notesWindow()?.isVisible(), 'open canvas from History');
  await wait(() => editor("active?.format === 'canvas'"), 'reopen canvas');
  assert.deepEqual(await shapes(), original);
  await capture(notesWindow(), 'canvas-dark');
  await editor("tabs.lastElementChild.click()");
  assert.deepEqual(await shapes(), annotated);
  await wait(() => editor(`(() => {
    const c = $('sheet'), ctx = c.getContext('2d');
    return ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data[3] === 255;
  })()`), 'restored screenshot pixels');
  await capture(notesWindow(), 'screenshot-dark');
  await editor("tabs.firstElementChild.click()");
  notesWindow().setSize(320, 320);
  await wait(() => editor("innerWidth === 320"), 'minimum canvas size');
  assert.ok(await editor("document.body.scrollWidth <= innerWidth && $('sheet').clientHeight > 70"));
  await capture(notesWindow(), 'canvas-small');
};
