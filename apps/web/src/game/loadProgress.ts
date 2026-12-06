import { useSyncExternalStore } from "react";

/**
 * Download progress of the scene's models and textures. The lazily loaded
 * scene feeds it from three's loading manager, so the loading screen can show
 * it without pulling three into the main bundle.
 */
export type LoadProgress = {
  active: boolean;
  progress: number;
  loaded: number;
  total: number;
};

let state: LoadProgress = { active: false, progress: 0, loaded: 0, total: 0 };
const listeners = new Set<() => void>();

export function setLoadProgress(next: LoadProgress) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLoadProgress(): LoadProgress {
  return useSyncExternalStore(subscribe, () => state);
}
