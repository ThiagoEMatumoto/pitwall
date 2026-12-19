import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExcalidrawUtils } from "./excalidraw-lazy";

// Preview do card do hub. PNG pequeno em data URL (a coluna diagrams.thumbnail
// é TEXT e o IPC recusa acima de 512 KB): 480 px no lado maior basta pra um
// card de ~220 px em tela 2x.
export const THUMBNAIL_MAX_PX = 480;
export const MAX_THUMBNAIL_DATAURL_BYTES = 512 * 1024;

import { useSyncExternalStore } from "react";
import { getCurrentThemeTokens, onThemeChange } from "@/app/useTheme";
import { schemeOf } from "@/lib/themes";

export function useDiagramScheme() {
  return schemeOf(useSyncExternalStore(onThemeChange, getCurrentThemeTokens));
}

export function diagramExportState(tokens = getCurrentThemeTokens()) {
  return schemeOf(tokens) === "light"
    ? {
        exportWithDarkMode: false,
        exportBackground: true,
        viewBackgroundColor: tokens.surface,
      }
    : { exportWithDarkMode: true, exportBackground: false };
}

// Em panoramas, preserve o início do fluxo. Centralizar pode mostrar só a seta entre nós.
// A cena salva e a exportação manual continuam inteiras.
export function thumbnailFrame(width: number, height: number) {
  const maxWidth = THUMBNAIL_MAX_PX - 32;
  const scale = Math.max(150 / height, Math.min(maxWidth / width, 268 / height));
  const w = width * scale;
  const h = height * scale;
  return { x: Math.max(16, (THUMBNAIL_MAX_PX - w) / 2), y: (300 - h) / 2, w, h };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("FileReader falhou"));
    reader.readAsDataURL(blob);
  });
}

// null = nada a gravar (cena vazia ou PNG acima do teto).
export async function renderThumbnail(
  utils: Pick<ExcalidrawUtils, "exportToCanvas">,
  elements: readonly unknown[],
  files: BinaryFiles | null,
): Promise<string | null> {
  const visible = elements.filter((e) => !(e as { isDeleted?: boolean }).isDeleted);
  if (visible.length === 0) return null;
  const appState = diagramExportState();
  const scene = await utils.exportToCanvas({
    elements: visible as never,
    appState,
    files,
    exportPadding: 0,
    maxWidthOrHeight: THUMBNAIL_MAX_PX * 2,
  });
  if (!scene.width || !scene.height) return null;
  const canvas = document.createElement("canvas");
  canvas.width = THUMBNAIL_MAX_PX;
  canvas.height = 300;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle =
    appState.viewBackgroundColor ||
    getComputedStyle(document.documentElement)
      .getPropertyValue("--color-thumb-ink")
      .trim();
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const { x, y, w, h } = thumbnailFrame(scene.width, scene.height);
  ctx.beginPath();
  ctx.rect(16, 16, canvas.width - 32, canvas.height - 32);
  ctx.clip();
  ctx.drawImage(scene, x, y, w, h);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) return null;
  const dataUrl = await blobToDataUrl(blob);
  return dataUrl.length > MAX_THUMBNAIL_DATAURL_BYTES ? null : dataUrl;
}
