// A manual edit is evidence only that this connection was used for input.
// Keep the fact, never the keystrokes. A later edit must survive the expiry
// of a reminder from an earlier connection to the same terminal.
export class InputReview {
  private edited = false;
  private remaining = 0;
  private started: number | null = null;

  sent() {
    this.edited = true;
  }

  attached() {
    if (this.edited) this.remaining = 6000;
    this.edited = false;
    return this.remaining > 0;
  }

  get pending() {
    return this.remaining > 0;
  }

  // Hidden tabs, other panes and modal tools do not spend reading time.
  display(visible: boolean, now = performance.now()) {
    if (this.started !== null)
      this.remaining = Math.max(0, this.remaining - (now - this.started));
    this.started = visible && this.pending ? now : null;
    return visible ? Math.ceil(this.remaining) : 0;
  }
}
