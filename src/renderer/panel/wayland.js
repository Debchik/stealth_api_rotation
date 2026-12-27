// Surface coordinates are logical pixels. Subtract interactive controls so
// the compositor delivers clicks to them even over a pass-through answer.
window.createPanelMask = (getState, send) => {
  let frame, last;
  const controls = 'a,button,input,textarea,select,summary,[contenteditable],[role="button"],.code-block,dialog';
  function subtract([l, t, r, b], { left, top, right, bottom }) {
    if (right <= l || left >= r || bottom <= t || top >= b) return [[l, t, r, b]];
    return [[l,t,r,top], [l,bottom,r,b], [l,Math.max(t,top),left,Math.min(b,bottom)],
      [right,Math.max(t,top),r,Math.min(b,bottom)]].filter(([x,y,a,z]) => x < a && y < z);
  }
  function calculate() {
    frame = undefined;
    const s = getState();
    if (!s?.waylandMask || !s.clickThrough || s.interactionLocked || s.compact) { last = ''; return; }
    const rects = [];
    const interactive = s.preferences.interactiveButtons !== false;
    const selector = interactive ? '#messages .assistant .markdown, .transcript-reply .markdown' :
      '#messages .assistant, .transcript-reply';
    if (!s.requestPreview && !document.querySelector('dialog[open],[role=menu]:not([hidden]),#quick-settings:not([hidden])')) {
      for (const element of document.querySelectorAll(selector)) {
        const area = element.closest('#content,#transcript')?.getBoundingClientRect();
        if (!area) continue;
        const bounds = element.getBoundingClientRect();
        let boxes = [[Math.max(0, area.left, bounds.left), Math.max(0, area.top, bounds.top),
          Math.min(innerWidth, area.right, bounds.right), Math.min(innerHeight, area.bottom, bounds.bottom)]];
        if (boxes[0][2] <= boxes[0][0] || boxes[0][3] <= boxes[0][1]) continue;
        if (interactive) for (const item of element.querySelectorAll(controls)) {
          const box = item.getBoundingClientRect();
          boxes = boxes.flatMap(rect => subtract(rect, box));
          if (boxes.length > 128) { boxes = []; break; }
        }
        for (const [left, top, right, bottom] of boxes) {
          const x = Math.ceil(left), y = Math.ceil(top);
          const w = Math.floor(right) - x, h = Math.floor(bottom) - y;
          if (w > 0 && h > 0 && rects.length < 128) rects.push([x, y, w, h]);
        }
      }
    }
    const key = JSON.stringify(rects);
    if (last !== key) { last = key; send(rects); }
  }
  function schedule() {
    if (getState()?.waylandMask && !frame) frame = requestAnimationFrame(calculate);
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['open', 'hidden', 'class'] });
  document.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  document.addEventListener('load', schedule, true);
  document.addEventListener('visibilitychange', () => { last = ''; schedule(); });
  return schedule;
};
