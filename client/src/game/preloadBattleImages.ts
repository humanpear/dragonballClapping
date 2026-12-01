import { getBattlePreloadImagePaths } from "./assetPaths";

export const BATTLE_PRELOAD_TIMEOUT_MS = 4000;

const preloadPromises = new Map<string, Promise<void>>();
const preloadedImages = new Map<string, HTMLImageElement>();

function preloadImage(src: string): Promise<void> {
  const cachedPromise = preloadPromises.get(src);

  if (cachedPromise) {
    return cachedPromise;
  }

  if (typeof Image === "undefined") {
    return Promise.resolve();
  }

  const image = new Image();
  preloadedImages.set(src, image);

  const promise = new Promise<void>((resolve) => {
    let settled = false;
    const finish = (loaded: boolean): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      image.onload = null;
      image.onerror = null;
      if (!loaded) {
        // A later attempt can recover after a temporary connection or decoding failure.
        preloadPromises.delete(src);
        preloadedImages.delete(src);
      }
      resolve();
    };
    const timeout = window.setTimeout(() => finish(false), BATTLE_PRELOAD_TIMEOUT_MS);
    image.onload = () => {
      if (typeof image.decode !== "function") {
        finish(true);
        return;
      }

      void image.decode().then(() => finish(true), () => finish(false));
    };
    image.onerror = () => finish(false);
    image.src = src;
  });

  preloadPromises.set(src, promise);
  return promise;
}

export function preloadBattleImages(isMobile = false): Promise<void> {
  return Promise.all(getBattlePreloadImagePaths(isMobile).map(preloadImage)).then(() => undefined);
}
