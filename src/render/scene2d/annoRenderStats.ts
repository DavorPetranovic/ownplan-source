/**
 * Plan annotation view renders since load (incremental scale stage 15): one
 * count per render of a dimension, text note or kit annotation view, so the
 * stress driver can report how many re-render on an edit. Dev builds expose
 * it as `window.__caddAnnoViews`.
 */
export const annoViewRenders = { n: 0 };

if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddAnnoViews = annoViewRenders;
