// Reading aloud with the voices installed in Windows: no network, nothing to download.
import { settings } from "./settings.ts";
import { toast } from "./ui.ts";

// The browser engine may also offer online voices, which send the text away: those are left out.
const voices = () => (window.speechSynthesis?.getVoices() ?? []).filter((v) => v.localService);
voices(); // the list is filled in the background after the first request

export const hush = () => window.speechSynthesis?.cancel();
/** Speaks `text`; asked again while it is still speaking the same, stops. */
let now = "";
export function speak(text: string) {
  const s = window.speechSynthesis, again = s?.speaking && now === text;
  s?.cancel();
  if (again) return;
  const lang = settings.ocr.from === "auto" ? "en" : settings.ocr.from;
  const fit = voices().filter((v) => v.lang.toLowerCase().startsWith(lang));
  const voice = fit.find((v) => /natural/i.test(v.name)) ?? fit.find((v) => v.default) ?? fit[0];
  if (!voice) return toast("Windows has no voice for this language. Add one in Windows Settings, Time & language, Speech", undefined, 7000);
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = settings.ocr.speed / 100;
  now = text;
  s.speak(u);
}
