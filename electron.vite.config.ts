import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// @xyflow (usado só pelo mapa e pela arquitetura, ambos lazy) ganha chunk próprio
// e estável. O recharts fica de fora de propósito: as deps exclusivas dele
// (d3-shape, es-toolkit) caem no chunk do MetricsArea e o vendor passa a importá-lo
// de volta (chunk circular); pôr d3-* junto faria mermaid e xyflow baixarem o
// recharts. Sem manualChunks o Rollup já dá ao recharts um chunk compartilhado.
// Nada do entry (react, dockview, xterm...) entra aqui.
function vendorChunk(id: string): string | undefined {
  return id.includes("/node_modules/@xyflow/") ? "vendor-xyflow" : undefined;
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@main": resolve("electron/main"),
        "@shared": resolve("shared"),
      },
    },
    build: {
      outDir: "out/main",
      lib: {
        entry: {
          index: resolve("electron/main/index.ts"),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@preload": resolve("electron/preload"),
        "@shared": resolve("shared"),
      },
    },
    build: {
      outDir: "out/preload",
      lib: {
        entry: resolve("electron/preload/index.ts"),
      },
    },
  },
  renderer: {
    root: "src",
    // publicDir default ('public' sob o root) → src/public servido em / no dev
    // e copiado pro out/renderer no build — é de onde o Excalidraw carrega as
    // fontes (window.EXCALIDRAW_ASSET_PATH em excalidraw-lazy.ts).
    // O define evita "process is not defined" no renderer (o bundle do
    // Excalidraw lê process.env.IS_PREACT).
    define: {
      "process.env.IS_PREACT": JSON.stringify("false"),
    },
    resolve: {
      alias: {
        "@": resolve("src"),
        "@shared": resolve("shared"),
      },
    },
    plugins: [react(), tailwindcss()],
    build: {
      outDir: "out/renderer",
      rollupOptions: {
        input: {
          index: resolve("src/index.html"),
        },
        output: {
          manualChunks: vendorChunk,
          // Sem isto o Rollup arrasta as dependências estáticas (react incluso)
          // para o chunk manual, e o entry passa a importar o vendor no boot.
          onlyExplicitManualChunks: true,
        },
      },
    },
  },
});
