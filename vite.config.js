import { defineConfig } from "vite";

// The family tree is a plain static page: Vite serves `index.html`, bundles the
// modules under `src/`, and serves the generated portrait sprite sheet from
// `public/`. `base: "./"` keeps the built page portable to any sub-path.
export default defineConfig({
  base: "./",
});
