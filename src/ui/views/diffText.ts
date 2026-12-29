const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

export function visibleText(text: string): string {
  return text.replace(DIRECTION_CONTROLS, (control) => `⟨U+${control.charCodeAt(0).toString(16).toUpperCase()}⟩`);
}
