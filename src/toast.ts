import { create } from 'zustand';

/** Petit message éphémère en bas de l'écran (« 3 clips copiés »…). */
export const useToast = create<{ msg: string | null; n: number }>(() => ({ msg: null, n: 0 }));

let timer = 0;
export function toast(msg: string) {
  useToast.setState((s) => ({ msg, n: s.n + 1 }));
  window.clearTimeout(timer);
  timer = window.setTimeout(() => useToast.setState({ msg: null }), 2600);
}
