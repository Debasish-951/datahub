/** Generates lightweight client-side IDs for widgets, templates, and local twins. */
let uid = 0;
export const newId = (p = "id") => `${p}${Date.now().toString(36)}${uid++}`;
