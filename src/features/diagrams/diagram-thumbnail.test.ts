import { PRESETS } from "@/lib/themes";
import { afterEach } from "vitest";
vi.mock("@/lib/ipc", () => ({ prefsApi: {} }));
afterEach(() => {
  vi.restoreAllMocks();
});

import { describe, expect, it, vi } from "vitest";
import {
  MAX_THUMBNAIL_DATAURL_BYTES,
  THUMBNAIL_MAX_PX,
  renderThumbnail,
  thumbnailFrame,
  diagramExportState,
} from "./diagram-thumbnail";

function utilsReturning(blob: Blob) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
    cb(blob),
  );
  return { exportToCanvas: vi.fn().mockResolvedValue({ width: 480, height: 27 }) };
}

describe("renderThumbnail", () => {
  it("exporta PNG limitado a THUMBNAIL_MAX_PX, sem os deletados, e devolve data URL", async () => {
    const utils = utilsReturning(new Blob(["png"], { type: "image/png" }));
    const live = { id: "a", type: "rectangle" };

    const out = await renderThumbnail(
      utils as never,
      [live, { id: "b", type: "rectangle", isDeleted: true }],
      null,
    );

    expect(out).toMatch(/^data:image\/png;base64,/);
    expect(utils.exportToCanvas).toHaveBeenCalledWith(
      expect.objectContaining({
        elements: [live],
        exportPadding: 0,
        maxWidthOrHeight: THUMBNAIL_MAX_PX * 2,
        files: null,
      }),
    );
  });

  it("exporta no modo escuro do editor e sem fundo branco fixo (o card põe o papel do tema)", async () => {
    const utils = utilsReturning(new Blob(["png"], { type: "image/png" }));
    await renderThumbnail(utils as never, [{ id: "a" }], null);
    const { appState } = utils.exportToCanvas.mock.calls[0][0];
    expect(appState).toMatchObject({
      exportWithDarkMode: true,
      exportBackground: false,
    });
  });

  it("cena vazia (ou só deletados) não exporta", async () => {
    const utils = utilsReturning(new Blob([]));
    expect(
      await renderThumbnail(utils as never, [{ id: "x", isDeleted: true }], null),
    ).toBeNull();
    expect(utils.exportToCanvas).not.toHaveBeenCalled();
  });

  it("PNG acima do teto do IPC vira null em vez de estourar o set-thumbnail", async () => {
    const big = new Blob([new Uint8Array(MAX_THUMBNAIL_DATAURL_BYTES)], {
      type: "image/png",
    });
    const out = await renderThumbnail(
      utilsReturning(big) as never,
      [{ id: "a" }],
      null,
    );
    expect(out).toBeNull();
  });
});

it("encaixa o panorama sem distorcer e preserva a margem de um quadro comum", () => {
  const { x, h, w } = thumbnailFrame(480, 27);
  expect(x).toBe(16);
  expect(thumbnailFrame(100, 200).x).toBe(173);
  expect(h).toBeGreaterThanOrEqual(150);
  expect(w / h).toBeCloseTo(480 / 27);
  expect(thumbnailFrame(480, 240).x).toBe(16);
});

it("exporta traços normais sobre superfície clara no Claro", () => {
  const tokens = PRESETS.find((p) => p.scheme === "light")!.tokens;
  expect(diagramExportState(tokens)).toEqual({
    exportBackground: true,
    exportWithDarkMode: false,
    viewBackgroundColor: tokens.surface,
  });
});

// Limites das cenas reais das três fixtures do wave2-hubs-review.
it.each([
  [1395, 532.33],
  [1580, 70],
  [3270, 334.33],
])("reserva ao menos meia caixa para a cena %d × %d", (width, height) => {
  const { x, y, w, h } = thumbnailFrame(width, height);
  expect(h).toBeGreaterThanOrEqual(150);
  expect(y).toBeGreaterThanOrEqual(16);
  expect(x).toBeGreaterThanOrEqual(16);
  expect(w / h).toBeCloseTo(width / height);
});
