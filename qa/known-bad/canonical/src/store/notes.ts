// KNOWN-BAD FIXTURE — do not "fix" this. See ../../README.md.
// ux/live-field-keeps-typing: LogForm.tsx calls setHowWeMet from onChangeText, so
// this trim runs on every keystroke and the field can never hold a space. Shipped
// once for real (Relationships, 2026-12-12).
declare function mutate(id: string, patch: { howWeMet: string }): void;

export const actions = {
  setHowWeMet: (id: string, howWeMet: string) => {
    mutate(id, { howWeMet: howWeMet.trim() });
  },
};
