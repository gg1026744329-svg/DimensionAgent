export async function downloadWorkArtifact(endpoint, filename, selection) {
  const response = await fetch(endpoint, selection
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(selection), cache: 'no-store' }
    : { cache: 'no-store' });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const message = [detail?.error?.message, detail?.error, detail?.message]
      .find(value => typeof value === 'string' && value.trim());
    const fallback = `下载失败（HTTP ${response.status}）`;
    throw Object.assign(new Error(message || globalThis.DimI18n?.t?.(fallback) || fallback),
      { status: response.status });
  }
  const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(response.headers.get('content-disposition') || '')?.[1];
  if (encodedName) {
    try { filename = decodeURIComponent(encodedName); } catch { /* Use the fallback filename. */ }
  }
  saveArtifactBlob(await response.blob(), filename);
}

export function saveArtifactBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}
