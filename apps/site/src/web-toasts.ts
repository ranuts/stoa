export interface Toast {
  text: string;
  undo?: () => void;
}

const SHOWN_MS = 2200;
const UNDO_SHOWN_MS = 8000;

/** Shows the latest message, and next to it every Undo until its own time is up. */
export function createToasts(show: (toasts: readonly Toast[]) => void): (text: string, undo?: () => void) => void {
  let toasts: Toast[] = [];
  const drop = (toast: Toast) => {
    if (!toasts.includes(toast)) return;
    toasts = toasts.filter((t) => t !== toast);
    show(toasts);
  };
  return (text, undo) => {
    const toast: Toast = {
      text,
      undo: undo && (() => {
        drop(toast);
        undo();
      }),
    };
    toasts = [...toasts.filter((t) => t.undo), toast];
    show(toasts);
    setTimeout(() => drop(toast), undo ? UNDO_SHOWN_MS : SHOWN_MS);
  };
}
