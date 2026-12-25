/// <reference types="vite/client" />

/** Build identity injected by vite.config.ts `define` (Help ▸ About This Build…). */
declare const __BUILD_INFO__: {
  /** Also available in a source archive without a Git checkout. */
  version: string;
  /** Short commit hash the bundle was built from ('unknown' outside a checkout). */
  sha: string;
  branch: string;
  /** Subject line of the built commit ('' on CI shallow clones without history). */
  subject: string;
  /** ISO timestamp of when the bundle was built. */
  buildTime: string;
  /** Vite mode: 'production' | 'development' | 'stable'. */
  mode: string;
  /** Recent commits as "hash|iso-date|subject", newest first (best-effort). */
  recent: string[];
};
