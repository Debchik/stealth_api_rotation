window.createArtemioImagePreview = function createImagePreview({ $, act, imageName, isCompact }) {
  let imagePreview;
  const content = $('preview-content');
  content.tabIndex = 0;
  content.setAttribute('role', 'region');
  content.setAttribute('aria-labelledby', 'preview-title');

  function renderPreviewLens() {
    const picture = $('preview-image');
    const lens = $('preview-lens');
    const pointer = imagePreview?.pointer;
    if (!pointer || !picture.complete || !picture.naturalWidth) {
      lens.hidden = true;
      return;
    }
    const { clientX, clientY } = pointer;
    const frame = $('preview-frame').getBoundingClientRect();
    const bounds = picture.getBoundingClientRect();
    const x = clientX - bounds.left;
    const y = clientY - bounds.top;
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height ||
        clientX < frame.left || clientX >= frame.right || clientY < frame.top || clientY >= frame.bottom) {
      lens.hidden = true;
      return;
    }
    lens.hidden = false;
    const size = lens.offsetWidth;
    const pixels = Math.round(size * window.devicePixelRatio);
    if (lens.width !== pixels || lens.height !== pixels) {
      lens.width = pixels;
      lens.height = pixels;
    }
    const scaleX = picture.naturalWidth / bounds.width;
    const scaleY = picture.naturalHeight / bounds.height;
    const sampleSize = size / 3;
    const context = lens.getContext('2d');
    context.clearRect(0, 0, pixels, pixels);
    context.drawImage(picture, (x - sampleSize / 2) * scaleX, (y - sampleSize / 2) * scaleY,
      sampleSize * scaleX, sampleSize * scaleY, 0, 0, pixels, pixels);
    lens.style.left = `${clientX - frame.left}px`;
    lens.style.top = `${clientY - frame.top}px`;
  }
  function trackPreviewPointer(event) {
    if (!imagePreview || event.pointerType === 'touch') return;
    imagePreview.pointer = { clientX: event.clientX, clientY: event.clientY };
    renderPreviewLens();
  }
  function clearPreviewPointer() {
    if (imagePreview) imagePreview.pointer = null;
    $('preview-lens').hidden = true;
  }
  content.addEventListener('keydown', event => {
    if (!imagePreview || event.isComposing || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Enter' && !$('zoom-image').hidden) {
      event.preventDefault();
      if (!event.repeat) $('zoom-image').click();
      return;
    }
    // At actual size the same keys scroll the image natively.
    if (content.classList.contains('zoomed')) return;
    const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
    const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
    if (!dx && !dy) return;
    event.preventDefault();
    const { left, top, width, height } = $('preview-image').getBoundingClientRect();
    const move = (position, step, start, size) => Math.max(start, Math.min(start + size - 1, (position ?? start + size / 2) + step * 20));
    imagePreview.pointer = {
      clientX: move(imagePreview.pointer?.clientX, dx, left, width),
      clientY: move(imagePreview.pointer?.clientY, dy, top, height),
    };
    renderPreviewLens();
  });
  content.addEventListener('blur', clearPreviewPointer);
  async function showImagePreview(image, index) {
    if(!image?.preview) return;
    const dialog=$('image-preview'), picture=$('preview-image');
    const preview = { wasCompact: isCompact(), temporary: image.temporary && image.id };
    imagePreview=preview;
    $('preview-title').textContent=imageName(image,index);
    picture.src=image.preview;
    $('zoom-image').hidden=true;
    dialog.showModal();
    if(preview.wasCompact) void act('compact',false);
    if(image.id) {
      const result=await act('image-preview',image.id);
      if(imagePreview===preview && result.ok && result.value) {
        picture.src=result.value;
        renderPreviewLens();
        $('zoom-image').hidden=false;
      }
    }
  }
  function closeImagePreview(restoreCompact = true) {
    if(!imagePreview) return;
    const { wasCompact }=imagePreview;
    imagePreview=null;
    clearPreviewPointer();
    $('image-preview').close();
    $('preview-image').removeAttribute('src');
    content.classList.remove('zoomed');
    $('zoom-image').setAttribute('aria-pressed','false');
    if(restoreCompact && wasCompact) void act('compact',true);
  }
  $('image-preview').onclick=event=>{if(event.target===$('image-preview')) closeImagePreview();};
  $('image-preview').addEventListener('cancel',event=>{event.preventDefault();closeImagePreview();});
  $('preview-image').addEventListener('pointerenter', trackPreviewPointer);
  $('preview-image').addEventListener('pointermove', trackPreviewPointer);
  $('preview-image').addEventListener('pointerleave', clearPreviewPointer);
  $('preview-image').addEventListener('pointercancel', clearPreviewPointer);
  $('preview-image').addEventListener('load', renderPreviewLens);
  content.addEventListener('scroll', renderPreviewLens);
  window.addEventListener('resize', renderPreviewLens);
  window.addEventListener('blur', clearPreviewPointer);
  $('close-image').onclick=()=>closeImagePreview();
  $('zoom-image').onclick=()=>{
    clearPreviewPointer();
    $('zoom-image').setAttribute('aria-pressed',String(content.classList.toggle('zoomed')));
    content.scrollTop=content.scrollLeft=0;
    renderPreviewLens();
  };

  return {
    retainScreenPreview(images) {
      if (imagePreview?.temporary && !images.some(image => image.id === imagePreview.temporary)) closeImagePreview();
    },
    show: showImagePreview,
    close: closeImagePreview,
    get active() { return !!imagePreview; },
  };
};
