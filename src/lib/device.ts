/** An iPhone or iPad, which calls itself a Mac. */
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const WAS_INSTALLED = "splitwisely-installed";
const isShown = (as: string) => window.matchMedia(`(display-mode: ${as})`).matches;

/**
 * Whether this is the installed app and not a browser tab. In full screen a page can't tell the two apart, so then it's what this window was before, which is
 * remembered for as long as it's open.
 */
export function isInstalled(): boolean {
  const installed = isShown("standalone") || isShown("minimal-ui") || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  try {
    if (installed) sessionStorage.setItem(WAS_INSTALLED, "1");
    else return isShown("fullscreen") && sessionStorage.getItem(WAS_INSTALLED) !== null;
  } catch {
    // Nowhere to remember it.
  }
  return installed;
}
