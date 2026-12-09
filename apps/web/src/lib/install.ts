import { store } from "./store";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

const standalone = (): boolean =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const installState = store<{ prompt: InstallEvent | null; installed: boolean }>({ prompt: null, installed: standalone() });

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installState.set((s) => ({ ...s, prompt: e as InstallEvent }));
});

window.addEventListener("appinstalled", () => installState.set({ prompt: null, installed: true }));

export async function promptInstall(): Promise<boolean> {
  const { prompt } = installState.get();
  if (!prompt) return false;
  await prompt.prompt();
  const choice = await prompt.userChoice;
  installState.set((s) => ({ ...s, prompt: null, installed: choice.outcome === "accepted" || s.installed }));
  return choice.outcome === "accepted";
}
