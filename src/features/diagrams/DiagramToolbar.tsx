import { useEffect, useRef, useState } from "react";
import { ArrowLeft, MoreHorizontal, Plus, Save } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type {
  Diagram,
  DiagramLink,
  DiagramVersionMeta,
} from "../../../shared/types/ipc";
import { diagramsApi } from "@/lib/ipc";
import { navigateToFeature, navigateToProject, navigateToTask } from "@/lib/nav";
import { useDiagramsStore } from "@/store/diagramsStore";
import { showToast } from "@/features/notifications/toast-store";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/primitives/Sheet";
import { Icon } from "@/components/ui/Icon";
import { Input } from "@/components/ui/Input";
import type { MenuSection } from "@/components/ui/Menu";
import { Popover } from "@/components/ui/primitives/Popover";
import { loadExcalidrawUtils } from "./excalidraw-lazy";
import {
  fromExcalidrawLibraryItems,
  toExcalidrawLibraryItems,
} from "./library-convert";
import { KIND_LABEL, PARENT_TYPE_LABEL } from "./diagram-labels";
import { LibraryCatalogDialog } from "./LibraryCatalogDialog";
import { restoreSceneElements } from "./restore-scene";
import {
  buildElements,
  type DiagramSkeletonElement,
} from "../../../shared/diagram-skeleton";
import { SessionDrawerButton } from "@/features/sessions/chat/artifacts/SessionDrawer";
import { blockSize, type BlockKind } from "../../../shared/diagram-shapes";

/** Bloco padrão inserido pelo menu "Inserir": o usuário edita depois. */
function defaultBlock(kind: BlockKind): DiagramSkeletonElement {
  const id = `${kind}-${crypto.randomUUID().slice(0, 8)}`;
  return kind === "entity"
    ? {
        id,
        type: "entity",
        name: "nova_entidade",
        fields: [
          { name: "id", type: "uuid", pk: true },
          { name: "nome", type: "text" },
        ],
      }
    : {
        id,
        type: "class",
        name: "NovaClasse",
        attributes: ["+ nome: string"],
        methods: ["+ executar(): void"],
      };
}

function formatWhen(ts: number): string {
  return new Date(ts).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ToolbarActions({
  label,
  sections,
  icon,
}: {
  label: string;
  sections: MenuSection[];
  icon: typeof Plus;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={ref}
        type="button"
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="focus-ring flex size-g8 shrink-0 items-center justify-center rounded-control text-text-dim transition hover:bg-fill-hover hover:text-text"
      >
        <Icon as={icon} />
      </button>
      <Popover
        open={open}
        anchorRef={ref}
        onOpenChange={setOpen}
        align="end"
        aria-label={label}
        className="w-[232px] p-g2"
      >
        {sections.map(({ title, items }) => (
          <section key={title}>
            <h3 className="px-g2 py-g1 text-caption text-text-dim">{title}</h3>
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                title={item.title}
                disabled={item.disabled}
                className={`focus-ring block h-g8 w-full rounded-control px-g2 text-left text-ui enabled:hover:bg-fill-hover disabled:opacity-40 ${item.danger ? "text-danger" : "text-text"}`}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                {item.label}
              </button>
            ))}
          </section>
        ))}
      </Popover>
    </>
  );
}

function LinkChip({ link }: { link: DiagramLink }) {
  const label = `${PARENT_TYPE_LABEL[link.parentType]} · ${link.parentId.slice(0, 8)}`;
  const navigate =
    link.parentType === "feature"
      ? () => navigateToFeature(link.parentId)
      : link.parentType === "task"
        ? () => navigateToTask(link.parentId)
        : link.parentType === "project"
          ? () => navigateToProject(link.parentId)
          : null;

  const base =
    "shrink-0 rounded-full border border-[var(--color-border)] px-g2 py-g0h text-caption text-[var(--color-text-dim)]";
  if (!navigate) {
    return <span className={base}>{label}</span>;
  }
  return (
    <button
      type="button"
      onClick={navigate}
      className={`${base} focus-ring transition hover:border-[var(--color-accent)]/60 hover:text-[var(--color-text)]`}
    >
      {label}
    </button>
  );
}

// "Atualizado pelo Claude" fica no chip por esta janela após um applyRemote.
const RECENT_REMOTE_MS = 8000;

export interface DiagramSyncState {
  status: "saved" | "saving" | "dirty";
  lastRemoteAt: number | null;
  version: number;
}

interface Props {
  diagram: Diagram;
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  syncState: DiagramSyncState;
  onSaveNow: () => void;
}

export function DiagramToolbar({
  diagram,
  excalidrawAPI,
  syncState,
  onSaveNow,
}: Props) {
  const rename = useDiagramsStore((s) => s.rename);
  const archive = useDiagramsStore((s) => s.archive);
  const unarchive = useDiagramsStore((s) => s.unarchive);
  const remove = useDiagramsStore((s) => s.remove);
  const select = useDiagramsStore((s) => s.select);

  const [title, setTitle] = useState(diagram.title);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [versions, setVersions] = useState<DiagramVersionMeta[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [libraryUrlOpen, setLibraryUrlOpen] = useState(false);
  const [libraryUrl, setLibraryUrl] = useState("");
  const [installingLibrary, setInstallingLibrary] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);

  // Rename externo (ex.: via MCP) atualiza o campo se o usuário não editou.
  useEffect(() => {
    setTitle(diagram.title);
  }, [diagram.title]);

  const commitTitle = () => {
    const next = title.trim();
    if (!next || next === diagram.title) {
      setTitle(diagram.title);
      return;
    }
    void rename(diagram.id, next);
  };

  const copyPng = async () => {
    if (!excalidrawAPI) return;
    try {
      const utils = await loadExcalidrawUtils();
      const blob = await utils.exportToBlob({
        elements: excalidrawAPI.getSceneElements(),
        appState: excalidrawAPI.getAppState(),
        files: excalidrawAPI.getFiles(),
        mimeType: "image/png",
      });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      showToast({ title: "PNG copiado", durationMs: 2500 });
    } catch (err) {
      showToast({
        title: "Falha ao copiar PNG",
        body: err instanceof Error ? err.message : String(err),
      });
    }
  };

  useEffect(() => {
    if (!excalidrawAPI) return;
    const copy = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        !(e.ctrlKey || e.metaKey) ||
        !e.altKey ||
        e.shiftKey ||
        e.code !== "KeyP"
      )
        return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      void copyPng();
    };
    window.addEventListener("keydown", copy);
    return () => window.removeEventListener("keydown", copy);
  }, [copyPng, excalidrawAPI]);

  const copySvg = async () => {
    if (!excalidrawAPI) return;
    try {
      const utils = await loadExcalidrawUtils();
      const svg = await utils.exportToSvg({
        elements: excalidrawAPI.getSceneElements(),
        appState: excalidrawAPI.getAppState(),
        files: excalidrawAPI.getFiles(),
      });
      await navigator.clipboard.writeText(svg.outerHTML);
      showToast({ title: "SVG copiado", durationMs: 2500 });
    } catch (err) {
      showToast({
        title: "Falha ao copiar SVG",
        body: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Importa um .excalidrawlib local: merge (da lib) com a biblioteca vigente,
  // persiste o resultado e aplica no editor com o painel aberto. O broadcast
  // do replace sincroniza outras janelas; o editor local ignora o eco por hash.
  const importLibraryFile = async (file: File) => {
    try {
      const utils = await loadExcalidrawUtils();
      const imported = await utils.loadLibraryFromBlob(file);
      const current = toExcalidrawLibraryItems(await diagramsApi.library.get());
      const merged = utils.mergeLibraryItems(current, imported);
      await diagramsApi.library.replace(fromExcalidrawLibraryItems(merged));
      if (excalidrawAPI) {
        await excalidrawAPI.updateLibrary({
          libraryItems: merged,
          merge: false,
          openLibraryMenu: true,
        });
      }
      showToast({
        title: `${imported.length} shapes adicionados`,
        durationMs: 2500,
      });
    } catch (err) {
      showToast({
        title: "Falha ao importar biblioteca",
        body: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const installLibraryByUrl = async () => {
    const url = libraryUrl.trim();
    if (!url || installingLibrary) return;
    setInstallingLibrary(true);
    try {
      // Fetch acontece no main (CSP + timeout/cap); o retorno já vem mergeado.
      const { added, items } = await diagramsApi.library.installUrl(url);
      if (excalidrawAPI) {
        await excalidrawAPI.updateLibrary({
          libraryItems: toExcalidrawLibraryItems(items),
          merge: false,
          openLibraryMenu: true,
        });
      }
      setLibraryUrlOpen(false);
      setLibraryUrl("");
      showToast({ title: `${added} shapes adicionados`, durationMs: 2500 });
    } catch (err) {
      showToast({
        title: "Falha ao instalar biblioteca",
        body: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstallingLibrary(false);
    }
  };

  // Insere um bloco no centro do viewport, já selecionado. Fica pinado
  // (layout "keep"): um patch do Claude não o tira de onde o usuário pôs.
  const insertBlock = async (kind: BlockKind) => {
    if (!excalidrawAPI) return;
    try {
      const utils = await loadExcalidrawUtils();
      const skel = defaultBlock(kind);
      const { width, height } = blockSize(skel);
      const app = excalidrawAPI.getAppState();
      const zoom = app.zoom.value;
      const cx = -app.scrollX + app.width / 2 / zoom;
      const cy = -app.scrollY + app.height / 2 / zoom;
      const built = buildElements(
        [{ ...skel, x: cx - width / 2, y: cy - height / 2 }],
        { positions: new Map(), routes: new Map() },
        { layout: "keep" },
      ).map((el) => ({ ...(el as object), index: null }));
      const restored = restoreSceneElements(utils, built);
      excalidrawAPI.updateScene({
        elements: [...excalidrawAPI.getSceneElementsIncludingDeleted(), ...restored],
        appState: {
          selectedElementIds: Object.fromEntries(
            restored.map((el) => [el.id, true as const]),
          ),
          selectedGroupIds: { [skel.id]: true },
        },
        captureUpdate: utils.CaptureUpdateAction.IMMEDIATELY,
      });
    } catch (err) {
      showToast({
        title:
          kind === "entity"
            ? "Falha ao inserir entidade"
            : "Falha ao inserir classe",
        body: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const openHistory = () => {
    setHistoryOpen(true);
    setVersionsLoading(true);
    diagramsApi
      .listVersions(diagram.id)
      .then((v) => setVersions(v))
      .catch(() => setVersions([]))
      .finally(() => setVersionsLoading(false));
  };

  const restoreVersion = async (version: number) => {
    setRestoring(version);
    try {
      // O broadcast diagram:updated atualiza store e editor (remoteScene).
      await diagramsApi.restoreVersion(diagram.id, version);
      setHistoryOpen(false);
      showToast({ title: `Versão ${version} restaurada`, durationMs: 2500 });
    } catch (err) {
      showToast({
        title: "Falha ao restaurar versão",
        body: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRestoring(null);
    }
  };

  const archived = diagram.status === "archived";

  // Re-render quando a janela de "Atualizado pelo Claude" expira — sem isso o
  // chip ficaria em accent até o próximo render por outro motivo.
  const remoteRecent =
    syncState.lastRemoteAt !== null &&
    Date.now() - syncState.lastRemoteAt < RECENT_REMOTE_MS;
  const [, setRemoteTick] = useState(0);
  useEffect(() => {
    if (!remoteRecent || syncState.lastRemoteAt === null) return;
    const t = setTimeout(
      () => setRemoteTick((n) => n + 1),
      RECENT_REMOTE_MS - (Date.now() - syncState.lastRemoteAt),
    );
    return () => clearTimeout(t);
  }, [remoteRecent, syncState.lastRemoteAt]);

  const syncChip =
    syncState.status === "saving"
      ? { label: "Salvando…", accent: false }
      : syncState.status === "dirty"
        ? { label: "Não salvo", accent: false }
        : remoteRecent
          ? {
              label: `Atualizado pelo Claude · v${syncState.version}`,
              accent: true,
            }
          : { label: `Salvo · v${syncState.version}`, accent: false };

  const visibleLinks = diagram.links.filter(
    (l) => l.parentType !== "session" && l.parentType !== "handoff",
  );

  return (
    <header className="flex h-g12 shrink-0 items-center gap-g2 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-g4 py-g2">
      {/* Fechar o editor dispara o flush com snapshot do unmount. */}
      <button
        type="button"
        onClick={() => void select(null)}
        aria-label="Voltar para diagramas"
        title="Voltar para diagramas"
        className="flex focus-ring h-g8 w-g8 shrink-0 items-center justify-center rounded-control text-[var(--color-text-dim)] outline-none transition hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        <Icon as={ArrowLeft} size={16} />
      </button>
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={commitTitle}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setTitle(diagram.title);
        }}
        aria-label="Título do diagrama"
        className="min-w-0 flex-1 truncate rounded-control border border-transparent bg-transparent px-g2 py-g1 text-ui font-semibold text-[var(--color-text)] outline-none transition hover:border-[var(--color-border)] focus:border-[var(--color-accent)]"
      />

      <span className="shrink-0 rounded-full bg-[var(--color-surface-2)] px-g2 py-g0h text-caption text-[var(--color-text-dim)]">
        {KIND_LABEL[diagram.kind]}
      </span>
      {archived && (
        <span className="shrink-0 rounded-full border border-[var(--color-border)] px-g2 py-g0h text-caption text-[var(--color-text-dim)]">
          Arquivado
        </span>
      )}

      {/* Autoria (sessão/handoff) mora no botão "Sessão", não em chips de id. */}
      {visibleLinks.length > 0 && (
        <div className="flex max-w-[40%] shrink-0 items-center gap-[6px] overflow-x-auto">
          {visibleLinks.map((link) => (
            <LinkChip key={`${link.parentType}:${link.parentId}`} link={link} />
          ))}
        </div>
      )}

      <SessionDrawerButton
        artifact={{ kind: "diagram", id: diagram.id }}
        title={diagram.title}
      />

      <span
        className={`shrink-0 whitespace-nowrap text-caption ${
          syncChip.accent
            ? "text-[var(--color-accent)]"
            : "text-[var(--color-text-dim)]"
        }`}
      >
        {syncChip.label}
      </span>

      <button
        type="button"
        onClick={onSaveNow}
        disabled={syncState.status === "saved"}
        title="Salvar (Ctrl+S)"
        className="pw-btn focus-ring flex size-g8 shrink-0 items-center justify-center rounded-control bg-accent-solid text-on-accent-solid transition disabled:bg-surface-2 disabled:text-text-dim"
      >
        <Icon as={Save} />
      </button>

      <ToolbarActions
        label="Inserir"
        icon={Plus}
        sections={[
          {
            title: "Blocos",
            items: [
              {
                label: "Nova entidade",
                onClick: () => void insertBlock("entity"),
                disabled: !excalidrawAPI,
                title: excalidrawAPI
                  ? "Tabela ER no centro da tela"
                  : "Editor ainda carregando",
              },
              {
                label: "Nova classe",
                onClick: () => void insertBlock("class"),
                disabled: !excalidrawAPI,
                title: excalidrawAPI
                  ? "Classe UML no centro da tela"
                  : "Editor ainda carregando",
              },
            ],
          },
        ]}
      />

      <ToolbarActions
        label="Mais ações"
        icon={MoreHorizontal}
        sections={[
          {
            title: "Exportar",
            items: [
              {
                label: "Copiar PNG",
                onClick: () => void copyPng(),
                disabled: !excalidrawAPI,
                title: excalidrawAPI ? "Ctrl+Alt+P" : "Editor ainda carregando",
              },
              {
                label: "Copiar SVG",
                onClick: () => void copySvg(),
                disabled: !excalidrawAPI,
                title: excalidrawAPI ? undefined : "Editor ainda carregando",
              },
            ],
          },
          {
            title: "Biblioteca",
            items: [
              {
                label: "Importar biblioteca…",
                onClick: () => fileInputRef.current?.click(),
              },
              {
                label: "Instalar por URL…",
                onClick: () => setLibraryUrlOpen(true),
              },
              {
                label: "Catálogo de bibliotecas…",
                onClick: () => setCatalogOpen(true),
              },
            ],
          },
          {
            title: "Arquivo",
            items: [
              { label: "Histórico…", onClick: openHistory },
              archived
                ? {
                    label: "Desarquivar",
                    onClick: () => void unarchive(diagram.id),
                  }
                : { label: "Arquivar", onClick: () => void archive(diagram.id) },
              {
                label: "Excluir…",
                onClick: () => setConfirmDelete(true),
                danger: true,
              },
            ],
          },
        ]}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept=".excalidrawlib,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset: escolher o mesmo arquivo de novo deve disparar onChange.
          e.target.value = "";
          if (file) void importLibraryFile(file);
        }}
      />

      <LibraryCatalogDialog
        open={catalogOpen}
        onClose={() => setCatalogOpen(false)}
        onLibraryChanged={(items) => {
          if (!excalidrawAPI) return;
          void excalidrawAPI.updateLibrary({
            libraryItems: toExcalidrawLibraryItems(items),
            merge: false,
            openLibraryMenu: true,
          });
        }}
      />

      <Sheet
        open={libraryUrlOpen}
        onClose={() => setLibraryUrlOpen(false)}
        title="Instalar biblioteca por URL"
        footer={
          <>
            <Button variant="ghost" onClick={() => setLibraryUrlOpen(false)}>
              Cancelar
            </Button>
            <Button
              disabled={installingLibrary || !libraryUrl.trim()}
              onClick={() => void installLibraryByUrl()}
            >
              {installingLibrary ? "Instalando…" : "Instalar"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-g2">
          <Input
            label="URL do arquivo .excalidrawlib"
            value={libraryUrl}
            onChange={(e) => setLibraryUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void installLibraryByUrl();
            }}
            placeholder="https://…/biblioteca.excalidrawlib"
            autoFocus
          />
          <p className="text-caption text-[var(--color-text-dim)]">
            Para AWS, GCP, Azure, UML e C4, use o “Catálogo de bibliotecas”. Outras
            estão em libraries.excalidraw.com.
          </p>
        </div>
      </Sheet>

      <Sheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="Histórico de versões"
        size="lg"
      >
        {versionsLoading ? (
          <p className="py-g4 text-ui text-[var(--color-text-dim)]">Carregando…</p>
        ) : versions.length === 0 ? (
          <p className="py-g4 text-ui text-[var(--color-text-dim)]">
            Nenhuma versão registrada.
          </p>
        ) : (
          <ul className="max-h-g80 overflow-y-auto">
            {versions.map((v) => (
              <li
                key={v.id}
                className="flex items-center justify-between gap-g3 border-b border-[var(--color-border)] py-g2 last:border-b-0"
              >
                <div className="min-w-0">
                  <p className="truncate text-ui text-[var(--color-text)]">
                    <span className="font-mono tabular-nums">v{v.version}</span> ·{" "}
                    {v.summary}
                  </p>
                  <p className="text-caption text-[var(--color-text-dim)]">
                    {v.author === "claude" ? "Claude" : "Você"} ·{" "}
                    {formatWhen(v.createdAt)}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  disabled={v.version === diagram.version || restoring !== null}
                  title={v.version === diagram.version ? "Versão atual" : undefined}
                  onClick={() => void restoreVersion(v.version)}
                >
                  {restoring === v.version
                    ? "Restaurando…"
                    : v.version === diagram.version
                      ? "Atual"
                      : "Restaurar"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>

      <Sheet
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Excluir diagrama"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                void remove(diagram.id);
              }}
            >
              Excluir
            </Button>
          </>
        }
      >
        <p className="text-ui text-[var(--color-text)]">
          Excluir <strong>{diagram.title}</strong>? O histórico de versões vai junto
          — essa ação não tem desfazer.
        </p>
      </Sheet>
    </header>
  );
}
