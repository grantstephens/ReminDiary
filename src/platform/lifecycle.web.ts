function onVisibility(wanted: DocumentVisibilityState, callback: () => void): () => void {
  const handle = () => {
    if (document.visibilityState === wanted) callback();
  };
  document.addEventListener('visibilitychange', handle);
  return () => document.removeEventListener('visibilitychange', handle);
}

export function onAppHidden(callback: () => void): () => void {
  return onVisibility('hidden', callback);
}

export function onAppShown(callback: () => void): () => void {
  return onVisibility('visible', callback);
}
