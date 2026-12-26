import { AppState, type AppStateStatus } from 'react-native';

function onStateChange(handle: (state: AppStateStatus) => void): () => void {
  const subscription = AppState.addEventListener('change', handle);
  return () => subscription.remove();
}

export function onAppHidden(callback: () => void): () => void {
  return onStateChange((state) => {
    if (state === 'background' || state === 'inactive') callback();
  });
}

export function onAppShown(callback: () => void): () => void {
  return onStateChange((state) => {
    if (state === 'active') callback();
  });
}
