// A clipboard read can wait on a permission prompt or an image upload.
// Moving to an editor, sidebar or frame need not change the active pane.
// Returning to the same terminal is not a new paste gesture.
export function pasteFocus() {
  const origin = document.activeElement;
  let moved = false;
  const leave = () => { moved = true; };
  origin?.addEventListener("blur", leave, { once: true });
  return {
    current: () => !moved && origin === document.activeElement,
    dispose: () => origin?.removeEventListener("blur", leave),
  };
}
