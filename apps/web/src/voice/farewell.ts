export const farewellClipUrl = "/audio/companion-goodbye.wav";

export function playFarewellClip(
  url: string,
  signal: AbortSignal,
  onset: (source: string) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const clip = new Audio(url);
    const startup = setTimeout(fail, 3500);
    function cleanup() {
      clearTimeout(startup);
      signal.removeEventListener("abort", fail);
      clip.onplaying = clip.onended = clip.onerror = null;
      clip.pause();
      clip.removeAttribute("src");
    }
    function fail() {
      cleanup();
      reject(new Error("The farewell audio could not play."));
    }
    clip.onplaying = () => {
      clearTimeout(startup);
      onset("clip");
    };
    clip.onended = () => {
      cleanup();
      resolve();
    };
    clip.onerror = fail;
    signal.addEventListener("abort", fail, { once: true });
    if (signal.aborted) fail();
    else void clip.play().catch(fail);
  });
}
