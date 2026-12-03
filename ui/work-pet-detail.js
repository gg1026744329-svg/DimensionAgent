const artDirectory = new URL('./pet-sprites/', import.meta.url);

export function createPetDetailView(sheet) {
  const canvas = document.createElement('canvas');
  canvas.className = 'wpet-detail-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  sheet.append(canvas);
  const context = canvas.getContext('2d');
  let actor = '';
  let quality = 'pixel';
  let source = null;
  let frame = 0;

  function paint() {
    const ready = quality !== 'pixel' && source?.naturalWidth && context;
    sheet.classList.toggle('has-detail-atlas', Boolean(ready));
    if (!ready) return;
    const width = source.naturalWidth / 4;
    const height = source.naturalHeight / 4;
    const targetWidth = quality === 'original' ? width : 128;
    const targetHeight = quality === 'original' ? height : 160;
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    context.clearRect(0, 0, targetWidth, targetHeight);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, frame % 4 * width, Math.floor(frame / 4) * height,
      width, height, 0, 0, targetWidth, targetHeight);
  }

  return {
    setActor(key, nextQuality) {
      if (actor === key && quality === nextQuality) return;
      quality = nextQuality;
      if (key !== actor || quality === 'pixel') {
        actor = key;
        source = null;
      }
      if (actor && quality !== 'pixel' && !source) {
        const image = new Image();
        source = image;
        image.onload = () => { if (source === image) paint(); };
        image.onerror = () => { if (source === image) { source = null; paint(); } };
        image.src = new URL(actor + '-detail.webp', artDirectory).href;
      }
      paint();
    },
    setFrame(index) { frame = index; paint(); },
    destroy() { source = null; canvas.remove(); },
  };
}
