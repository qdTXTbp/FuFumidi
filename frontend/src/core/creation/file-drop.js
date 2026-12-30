// During dragover Chromium protects files and paths. Only count file items
// when available. The drop handler still validates the actual list and paths.
export function isFileDrag(transfer, single = false) {
  if (!transfer?.types?.includes('Files')) return false;
  if (!single) return true;
  const exposed = transfer.files?.length || Array.from(transfer.items || []).filter(item => item.kind === 'file').length;
  return exposed <= 1;
}

export function leftDropZone(event) {
  const next = event.relatedTarget;
  return !next?.nodeType || !event.currentTarget.contains(next);
}
