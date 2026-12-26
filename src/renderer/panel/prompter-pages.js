window.createArtemioPrompterPages = function createPages({ text, act, onLoad, onError }) {
  const speech = window.ArtemioPrompterSpeech;
  let observer, version = 0, words = [], cursor = -1, mark, highlight = true;
  let blocks = [];

  function clearMark() {
    window.CSS?.highlights?.delete('prompter-word');
    mark?.remove();
    mark = undefined;
  }

  function clear() {
    version++;
    observer?.disconnect();
    clearMark();
    blocks = [];
    words = [];
    cursor = -1;
    text.textContent = '';
  }

  function plain(value, offset, style) {
    if (!value) return;
    const node = document.createTextNode(value);
    if (style) {
      const span = document.createElement('span');
      window.ArtemioPrompterPaste.apply(span, style);
      span.appendChild(node);
      text.appendChild(span);
    } else text.appendChild(node);
    blocks.push({ node, offset, end: offset + value.length });
  }

  // Keep the page dimensions stable while only decoding images near the viewport.
  async function render(value, sessionId, documents, styles) {
    clear();
    const revision = version;
    const request = async (id, number) => (await act('teleprompter-page', { sessionId, id, number }))?.value;
    function formatted(start, end) {
      for (const run of styles) {
        if (run.start < start || run.end > end) continue;
        plain(value.slice(start, run.start), start);
        plain(value.slice(run.start, run.end), run.start, run.style);
        start = run.end;
      }
      plain(value.slice(start, end), start);
    }
    text.classList.toggle('with-styles', styles.length > 0);
    if (!documents.length) {
      formatted(0, value.length);
      return;
    }
    const fail = () => { if (revision === version) onError(); };
    const queue = new Set();
    let loading = false;
    async function loadImages() {
      if (loading) return;
      loading = true;
      for (const page of queue) {
        queue.delete(page);
        const src = await request(page.dataset.document, Number(page.dataset.page));
        if (revision !== version) return;
        if (!src) return fail();
        if (page.dataset.visible) page.firstChild.src = src;
      }
      loading = false;
    }
    observer = new window.IntersectionObserver(entries => {
      if (revision !== version) return;
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) {
          target.dataset.visible = 'true';
          if (!target.firstChild.hasAttribute('src')) queue.add(target);
        } else {
          queue.delete(target);
          delete target.dataset.visible;
          target.firstChild.removeAttribute('src');
        }
      }
      void loadImages();
    }, { root: text, rootMargin: '350px 0px' });
    let offset = 0;
    for (const doc of documents) {
      const pages = await request(doc.id);
      if (revision !== version) return;
      if (!pages?.length) return fail();
      formatted(offset, doc.start);
      pages.forEach(({ width, height, words: boxes }, index) => {
        const page = document.createElement('div');
        page.className = 'prompter-page';
        page.dataset.document = doc.id;
        page.dataset.page = String(index + 1);
        page.style.aspectRatio = width + ' / ' + height;
        const image = document.createElement('img');
        image.draggable = false;
        const last = boxes.at(-1);
        image.alt = last ? value.slice(doc.start + boxes[0].start, doc.start + last.start + last.length) : '';
        page.appendChild(image);
        text.appendChild(page);
        for (const box of boxes) {
          const start = doc.start + box.start;
          blocks.push({ page, box, offset: start, end: start + box.length });
        }
        observer.observe(page);
      });
      offset = doc.end;
    }
    formatted(offset, value.length);
    onLoad();
  }

  function index(value) {
    words = speech.tokenize(value);
    let i = 0;
    for (const word of words) {
      while (i < blocks.length && blocks[i].end <= word.start) i++;
      if (blocks[i]?.offset <= word.start) word.block = blocks[i];
    }
    return words.some(word => word.block);
  }

  function position(word) {
    const block = word.block;
    if (!block) return;
    if (block.page) {
      const { page, box } = block;
      const bounds = page.getBoundingClientRect();
      return { top: bounds.top + box.y * bounds.height, left: bounds.left + box.x * bounds.width,
        width: box.w * bounds.width, height: box.h * bounds.height };
    }
    const range = document.createRange();
    range.setStart(block.node, word.start - block.offset);
    range.setEnd(block.node, Math.min(block.end, word.end) - block.offset);
    const { top, left, width, height } = range.getBoundingClientRect();
    return { top, left, width, height, range };
  }

  function show(scroll = true, showMarker = highlight) {
    clearMark();
    const word = words[cursor];
    const rect = word && position(word);
    if (!rect) return;
    if (showMarker && rect.range) {
      window.CSS.highlights.set('prompter-word', new window.Highlight(rect.range));
    } else if (showMarker) {
      const { page, box } = word.block;
      mark = document.createElement('span');
      mark.className = 'prompter-marker';
      for (const [key, value] of Object.entries({ left: box.x, top: box.y, width: box.w, height: box.h })) {
        mark.style[key] = value * 100 + '%';
      }
      page.appendChild(mark);
    }
    if (!scroll) return;
    const bounds = text.getBoundingClientRect();
    const y = rect.top - bounds.top;
    const x = rect.left - bounds.left;
    if (y < 12 || y + rect.height > bounds.height * .58) text.scrollTop += y - bounds.height * .3;
    if (x < 6 || x + rect.width > bounds.width - 12) text.scrollLeft += x - bounds.width * .3;
  }

  function anchor(x, y, clicked = false) {
    if (!words.length) return;
    // Locate the nearest printed line without measuring every glyph in a long script.
    let low = 0, high = words.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const rect = position(words[mid]);
      if (rect && rect.top + rect.height < y) low = mid + 1;
      else high = mid;
    }
    let distance = Infinity;
    for (let i = Math.max(0, low - 15); i < Math.min(words.length, low + 60); i++) {
      const rect = position(words[i]);
      if (!rect) continue;
      const dx = Math.max(rect.left - x, x - rect.left - rect.width, 0);
      const dy = Math.max(rect.top - y, y - rect.top - rect.height, 0);
      const d = dx + dy * 15;
      if (d < distance) { distance = d; cursor = i; }
    }
    if (clicked) show(false);
    else { cursor = Math.max(-1, cursor - 1); clearMark(); }
  }

  function begin(value) {
    if (!index(value)) return false;
    cursor = -1;
    if (text.scrollTop > 4) {
      const bounds = text.getBoundingClientRect();
      anchor(bounds.left + 12, bounds.top + 10);
    }
    return true;
  }

  function advance(hypothesis) {
    const next = speech.locate(words, cursor, hypothesis);
    if (next === cursor) return;
    cursor = next;
    show();
  }

  function moveWord(step) {
    for (let i = cursor + step; i >= 0 && i < words.length; i += step) {
      if (!words[i].block) continue;
      cursor = i;
      break;
    }
    // Keep the keyboard position visible even if automatic highlighting is off.
    show(true, true);
  }

  return { clear, render, begin, advance, clearMark, anchor, show, moveWord,
    rewind() { clearMark(); cursor = -1; },
    setHighlight(enabled) { highlight = enabled; show(false); },
  };
};
