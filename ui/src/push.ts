import { send } from "./api.js";
import type { PushState } from "./state.js";
import { t } from "./i18n.js";
import { toast } from "./toast.js";
import { b64u8 } from "./text.js";

// Notifications to the phone: the service worker /sw.js shows what the server pushes.

export async function pushCheck(): Promise<PushState> {
  // browsers allow push only over https: an HQ on plain http (inside a tailnet) never gets it, home screen or not
  if (!window.isSecureContext) return "insecure";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const subscription = reg && (await reg.pushManager.getSubscription());
    return subscription && Notification.permission === "granted" ? "on" : "off";
  } catch {
    return "off";
  }
}

export async function pushOn(): Promise<boolean> {
  try {
    if ((await Notification.requestPermission()) !== "granted") {
      toast(t("Notifications are off in the device settings"));
      return false;
    }
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    const k = (await (await fetch("/push/key", { cache: "no-store" })).json()) as { key: string };
    const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u8(k.key) });
    return await send("/push/subscribe", subscription.toJSON());
  } catch (e) {
    toast(t("Notifications could not be switched on: {why}", { why: e instanceof Error ? e.message : String(e) }));
    return false;
  }
}

export async function pushProbe(): Promise<void> {
  const r = await fetch("/push/probe", { method: "POST", headers: { "X-HQ": "1", "Content-Type": "application/json" }, body: "{}" });
  const d = r.ok ? ((await r.json()) as { devices: number }) : { devices: 0 };
  if (!d.devices) toast(t("No notification delivered"));
}

/** True inside the iPhone app: it names itself in the user agent and handles notifications and the company itself. */
export const inApp = (): boolean => /\btpng-ios\//.test(navigator.userAgent);
