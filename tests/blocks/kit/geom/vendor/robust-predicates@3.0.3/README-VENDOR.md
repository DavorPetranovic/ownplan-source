# robust-predicates 3.0.3 (vendored)

- Upstream: https://github.com/mourner/robust-predicates, npm `robust-predicates@3.0.3`, licence **Unlicense** (`LICENSE` beside this file).
- Files: `util.js`, `orient2d.js`, `orient3d.js`, `incircle.js`, copied unmodified from the package's `esm/` folder on 2026-11-09 (insphere is not used).
- Why vendored: the conformance kit has zero third-party dependencies (design D6, D26). The root tree has a copy only as an extraneous transitive package, which can vanish at any `npm ci`.
- Re-exported by `../../predicates.js`, typed by `../../predicates.d.ts`.

sha256 of the copies (LF line endings, as in the package and in git; a CRLF checkout hashes differently):

```
7b6ed8737cbee96fb413a312e6aaadd84ce9e9594847949f7b4bc8b3dac2cd14  util.js
ba1af2b1ea71924fa2e0a3e50b8972d3a83ab9a9f406dd73e851c9763a8eb741  orient2d.js
6e122bc0c0b461d0cdf37e2caa458a823556630a20b044069e57391641acd97a  orient3d.js
784e4c897b00289869c9a9e51e0281ac550853e399a8df664afaf29494fe85b5  incircle.js
```
