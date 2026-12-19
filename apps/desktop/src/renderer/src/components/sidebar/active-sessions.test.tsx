// @vitest-environment jsdom
/**
 * VC-374 — what the Previous band's `statusEntries` read answers to.
 *
 * That read is a project-wide windowed scan over `status_changed` events run
 * on the main thread. It used to be keyed on `liveSignature` — the join of
 * every open terminal pane and chat tab in the project — so every pane open,
 * split, chat tab open or close re-ran it for a column history nothing had
 * moved. These cases pin the replacement trigger at the real seam: the stores
 * the sidebar subscribes to, not a stub of the component's inputs.
 *
 * A pane or a tab opening writes no `status_changed` event, so it must issue no
 * read; a column move is exactly what writes one, so it must issue exactly one.
 * A same-column reorder sits between the two: it permutes the board array but
 * changes no ticket's column, so it must issue no read either.
 *
 * The mount read is the baseline every case counts from.
 */
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  EMPTY_SESSION_USAGE_SUMMARY,
  PERSON_STARTED,
  type ChatSessionRecord,
  type Project,
  type SessionListingRow,
  type Ticket,
  type TicketStatus,
} from "@volli/shared";

import { ActiveSessions } from "./active-sessions";
import { PREVIOUS_BAND_LIMIT } from "./active-session-listing";
import { chatTabId } from "@renderer/components/ticket/ticket-chat-tab";
import { SidebarProvider } from "@renderer/components/ui/sidebar";
import { useBoardStore } from "@renderer/stores/board";
import { useChatDraftsStore } from "@renderer/stores/chat-drafts";
import { useChatSessionsStore } from "@renderer/stores/chat-sessions";
import { useProjectSessionsStore } from "@renderer/stores/project-sessions";
import { useRemoteSessionAvailabilityStore } from "@renderer/stores/remote-session-availability";
import { projectScope, useSessionsStore, type SessionLaunch } from "@renderer/stores/sessions";
import { useSessionOrderStore } from "@renderer/stores/session-order";
import { DEFAULT_PROJECT_UI, useProjectUiStore } from "@renderer/stores/project-ui";

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn(), success: vi.fn() }),
}));

const PROJECT: Project = {
  id: "p1",
  name: "Volli Code",
  path: "/code/volli-code",
  ticketPrefix: "VC",
  colorIndex: 0,
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 1,
};

function ticket(id: string, status: TicketStatus, order: number): Ticket {
  return {
    id,
    projectId: PROJECT.id,
    ticketNumber: Number(id.slice(1)),
    title: `Ticket ${id}`,
    body: "",
    status,
    priority: "medium",
    labels: [],
    usesWorktree: true,
    preferredHarnessId: "claude-code",
    order,
    worktreePath: null,
    branch: null,
    baseBranch: null,
    prUrl: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Two tickets in Todo, one in Doing — enough to reorder and to move across. */
const seedTickets = (): Ticket[] => [
  ticket("t1", "todo", 0),
  ticket("t2", "todo", 1),
  ticket("t3", "doing", 0),
];

/** A bare shell launch: no harness command line, so no expectation. */
const LAUNCH: SessionLaunch = {
  title: "Shell",
  harnessId: "claude-code",
  launchKind: "shell",
  createdAt: 0,
};

const statusEntries = vi.fn(async () => ({ ok: true as const, entries: [] }));
/**
 * The project listing door. Its return type is taken FROM the bridge rather
 * than written out here, because this mock has to answer the refusal arm too
 * (VC-383): a listing that fails must not read as a listing that is empty, and
 * a hand-mirrored success-only shape would not let a test say so.
 */
const listSessions = vi.fn(
  async (): Promise<Awaited<ReturnType<typeof window.api.sessions.list>>> => ({
    ok: true as const,
    sessions: [],
  }),
);
const latestSignals = vi.fn(async () => ({ ok: true as const, signals: [] }));
const setRead = vi.fn(async () => ({ ok: true as const }));
const peekContent = vi.fn(async () => ({
  ok: true as const,
  content: {
    sessionId: "c1",
    entries: [{ at: 1, role: "assistant" as const, text: "Ran the suite", tools: [] }],
    question: null,
    turns: 1,
    turnDepth: 0,
    unreadable: 0,
    lastActivityAt: 1,
  },
}));
/**
 * The board's move door. Answers with the slice as the store holds it AFTER the
 * optimistic move, which is what main would confirm — so the reconcile cannot
 * introduce a second signature change of its own.
 */
const move = vi.fn(async () => ({
  ok: true as const,
  tickets: [...(useBoardStore.getState().ticketsByProject[PROJECT.id] ?? [])],
}));

function installApi(): void {
  Object.defineProperty(window, "api", {
    configurable: true,
    value: {
      sessions: { list: listSessions, setRead, peekContent },
      tickets: { statusEntries, latestSignals, move },
      // Opening a chat row adopts its Session, and adoption builds the resident
      // client over this bridge. Absent, the activation throws before the row
      // is ever read — which is the one thing these cases are about.
      sessionRpc: {
        onEvent: () => () => {},
        request: vi.fn(async () => ({ ok: true })),
        subscribe: vi.fn(() => () => {}),
      },
    },
  });
}

let root: Root | null = null;
let container: HTMLElement | null = null;

async function mount(): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <SidebarProvider>
        <ActiveSessions project={PROJECT} visible />
      </SidebarProvider>,
    );
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  installApi();
  useBoardStore.getState().hydrate({ [PROJECT.id]: seedTickets() }, { [PROJECT.id]: [] });
  useSessionsStore.setState({
    byOwner: {},
    sessionOwner: {},
    lastOutputAt: {},
    parkState: {},
    harness: {},
    starting: {},
  });
  useChatSessionsStore.setState({
    sessions: {},
    openTabs: {},
    rehomedTicketBySession: {},
    starting: {},
  });
  useChatDraftsStore.setState({ drafts: {} });
  useProjectSessionsStore.setState({ byProject: {}, listingState: {} });
  useSessionOrderStore.setState({ held: {}, holds: 0 });
  useProjectUiStore.setState({ byProject: {} });
});

afterEach(async () => {
  if (root !== null) {
    await act(async () => {
      root?.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
});

describe("ActiveSessions ticket history (VC-374)", () => {
  it("reads the column history once when the band mounts", async () => {
    await mount();

    expect(statusEntries).toHaveBeenCalledTimes(1);
    expect(statusEntries).toHaveBeenCalledWith({ projectId: PROJECT.id });
  });

  it("issues no read when a terminal pane opens, splits, or closes", async () => {
    await mount();

    await act(async () => {
      useSessionsStore.getState().addSession(projectScope(PROJECT.id), "sess-1", LAUNCH);
    });
    expect(statusEntries).toHaveBeenCalledTimes(1);

    await act(async () => {
      useSessionsStore.getState().addSplit(PROJECT.id, "sess-1", "sess-1", "sess-2", "vertical");
    });
    expect(statusEntries).toHaveBeenCalledTimes(1);

    await act(async () => {
      useSessionsStore.getState().closeSession(PROJECT.id, "sess-1");
    });
    expect(statusEntries).toHaveBeenCalledTimes(1);
  });

  it("issues no read when a chat tab opens or closes", async () => {
    await mount();

    await act(async () => {
      useChatSessionsStore.getState().openChatTab(PROJECT.id, "chat-1");
    });
    expect(statusEntries).toHaveBeenCalledTimes(1);

    await act(async () => {
      useChatSessionsStore.getState().closeChatTab(PROJECT.id, "chat-1");
    });
    expect(statusEntries).toHaveBeenCalledTimes(1);
  });

  it("issues no read for a same-column reorder, which writes no status event", async () => {
    await mount();

    await act(async () => {
      await useBoardStore.getState().moveTicket(PROJECT.id, "t1", "todo", 1);
    });

    // The reorder did happen — the board array is permuted — and still no read.
    expect(
      useBoardStore
        .getState()
        .ticketsByProject[PROJECT.id]?.map((currentTicket) => currentTicket.id),
    ).toEqual(["t2", "t1", "t3"]);
    expect(statusEntries).toHaveBeenCalledTimes(1);
  });

  it("issues exactly one read when a UI drag moves a ticket between columns", async () => {
    await mount();

    await act(async () => {
      await useBoardStore.getState().moveTicket(PROJECT.id, "t3", "done", 0);
    });

    expect(statusEntries).toHaveBeenCalledTimes(2);
  });

  it("issues exactly one read when a CLI move arrives as a wholesale hydrate", async () => {
    await mount();

    await act(async () => {
      useBoardStore.getState().hydrate(
        {
          [PROJECT.id]: [
            ticket("t1", "backlog", 0),
            ticket("t2", "todo", 0),
            ticket("t3", "doing", 0),
          ],
        },
        { [PROJECT.id]: [] },
      );
    });

    expect(statusEntries).toHaveBeenCalledTimes(2);
  });
});

describe("ActiveSessions bands while the listing is read (VC-383)", () => {
  const loading = () => container?.querySelectorAll('[aria-label="Loading sessions"]') ?? [];
  const bandText = (band: string) =>
    container?.querySelector(`[data-session-band="${band}"]`)?.textContent ?? "";

  it("holds the rows' box in both bands until the project's listing answers", async () => {
    // A listing that never answers: the bands must not claim the project is
    // empty for as long as the baseline read is in flight.
    let answer: (() => void) | null = null;
    listSessions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ ok: true as const, sessions: [] });
        }),
    );
    await mount();

    expect(loading().length).toBe(2);
    expect(bandText("active")).toContain("Active");
    expect(container?.querySelector("[data-next-action]")).toBeNull();
    expect(bandText("active")).not.toContain("No active sessions");
    expect(bandText("previous")).not.toContain("Nothing yet");

    await act(async () => {
      answer?.();
    });
    expect(loading().length).toBe(0);
    expect(bandText("active")).not.toContain("No active sessions");
    expect(bandText("previous")).not.toContain("Nothing yet");
  });

  it("removes the successfully empty Active group, leaving Previous and its filter first", async () => {
    await mount();

    expect(loading().length).toBe(0);
    expect(bandText("active")).not.toContain("No active sessions");
    expect(bandText("previous")).not.toContain("Nothing yet");
    expect(container?.querySelector('[data-next-action="active"]')).toBeNull();
    expect(container?.querySelector('[data-next-action="previous"]')).toBeNull();
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
    expect(
      container
        ?.querySelector("[data-session-bands]")
        ?.firstElementChild?.getAttribute("data-session-band"),
    ).toBe("previous");
    const previous = container?.querySelector<HTMLElement>('[data-session-band="previous"]');
    expect(previous?.style.marginTop).toBe("0px");
    expect(previous?.querySelector('[data-nav-offset="0"]')?.textContent).toContain("Previous");
    expect(previous?.querySelector('[aria-label="Filter"]')).not.toBeNull();
    // No placeholder rows, explainer or zero count.
    expect(bandText("active")).not.toContain("Start a chat");
    expect(bandText("previous")).not.toContain("Return to earlier sessions");
    expect(container?.querySelector("[data-band-count]")).toBeNull();
  });

  it("stands both skeletons down when the project listing fails, without either false empty", async () => {
    listSessions.mockResolvedValueOnce({ ok: false as const, error: "db locked" });

    await mount();

    expect(loading().length).toBe(0);
    expect(bandText("active")).not.toContain("No active sessions");
    expect(bandText("previous")).not.toContain("Nothing yet");
    expect(bandText("active")).toContain("Active");
    expect(bandText("active")).toContain("Couldn't load sessions");
    expect(bandText("previous")).not.toContain("Couldn't load sessions");
    expect(container?.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(container?.querySelector("[data-next-action]")).toBeNull();
  });

  it("names a host that grants no Sessions, once, instead of either empty (VC-713, B3)", async () => {
    const reason = "Sessions aren’t available on box — update it to use them here";
    useRemoteSessionAvailabilityStore.setState({ unavailable: { [PROJECT.id]: reason } });
    try {
      await mount();
      expect(bandText("active")).toContain(reason);
      expect(bandText("active")).not.toContain("No active sessions");
      expect(bandText("previous")).not.toContain(reason);
      expect(bandText("previous")).not.toContain("Nothing yet");
      expect(container?.querySelector("[data-next-action]")).toBeNull();
    } finally {
      await act(async () => useRemoteSessionAvailabilityStore.setState({ unavailable: {} }));
    }
  });
});

/**
 * VC-30 — the bands as the peek's surface.
 *
 * These are the hook's first real exercise, and every one of them is a
 * statement about state over time rather than about markup: a card that opens
 * only after the pointer has come to REST, a press that dismisses without
 * cancelling the drag it may be starting, a band that keeps still while
 * somebody is aiming at it. Fake timers throughout, because the dwell is the
 * subject.
 */
const NOW = 1_700_000_000_000;

function chatRecord(overrides: Partial<ChatSessionRecord> = {}): ChatSessionRecord {
  return {
    sessionId: "c1",
    title: "Session one",
    projectId: PROJECT.id,
    ticketId: "t3",
    createdAt: NOW - 60_000,
    adapterId: null,
    live: true,
    activity: "idle",
    waitingOn: null,
    outcome: null,
    lastActivityAt: NOW - 60_000,
    bornTicketless: false,
    role: "ticket",
    parentSessionId: null,
    model: { providerId: "anthropic", modelId: "claude", reasoningLevel: "medium" },
    ...overrides,
  };
}

function listingRow(
  record: ChatSessionRecord,
  unreadSince: number | null = null,
): SessionListingRow {
  return {
    kind: "chat",
    record,
    usage: EMPTY_SESSION_USAGE_SUMMARY,
    provenance: PERSON_STARTED,
    ...(unreadSince === null ? {} : { read: { unreadSince } }),
  };
}

function seedSessions(rows: readonly SessionListingRow[]): void {
  listSessions.mockImplementation(async () => ({ ok: true as const, sessions: [...rows] }));
}

const rowElement = (rowId: string): HTMLElement => {
  const found = container?.querySelector<HTMLElement>(`[data-peek-row="${rowId}"]`);
  if (found === null || found === undefined) throw new Error(`no row ${rowId}`);
  return found;
};

/** The row's own activation target — a `<li>`'s button, or the folder button itself. */
const rowButton = (rowId: string): HTMLElement => {
  const row = rowElement(rowId);
  return row instanceof HTMLButtonElement ? row : row.querySelector<HTMLElement>("button")!;
};

const bands = (): HTMLElement => {
  const found = container?.querySelector<HTMLElement>("[data-session-bands]");
  if (found === null || found === undefined) throw new Error("no session bands");
  return found;
};

const textOfBand = (band: string): string =>
  container?.querySelector(`[data-session-band="${band}"]`)?.textContent ?? "";

/** The Active band's rows, in the order it is drawing them. */
const activeRowIds = (): string[] =>
  [
    ...(container?.querySelectorAll<HTMLElement>('[data-session-band="active"] [data-peek-row]') ??
      []),
  ].map((row) => row.dataset.peekRow ?? "");

const card = (): HTMLElement | null => document.body.querySelector("[data-peek-card]");

async function pointerOver(rowId: string): Promise<void> {
  await act(async () => {
    rowButton(rowId).dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  });
}

async function press(rowId: string, key: string): Promise<void> {
  await act(async () => {
    rowButton(rowId).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  });
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/**
 * jsdom's rendering frame is one shared timer on the global clock. Dropped
 * while still fake, it stays "scheduled" and no later requestAnimationFrame in
 * this file fires. So unmount while the clock is fake (a mounted tree keeps
 * re-arming it), drain what that queued, and only then go real.
 */
async function leaveFakeTimers(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
  for (let i = 0; i < 10 && vi.getTimerCount() > 0; i++)
    await act(async () => vi.runOnlyPendingTimers());
  vi.useRealTimers();
}

describe("the peek on the left bands (VC-30)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });

  afterEach(leaveFakeTimers);

  it("shows Active for a new row and removes the group only after its quiet window", async () => {
    seedSessions([]);
    await mount();
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
    seedSessions([
      listingRow(
        chatRecord({ ticketId: null, bornTicketless: true, role: "project", lastActivityAt: NOW }),
      ),
    ]);
    await act(async () => {
      await useProjectSessionsStore.getState().refresh(PROJECT.id);
    });
    expect(textOfBand("active")).toContain("Active1");
    expect(rowElement("chat:c1").getAttribute("data-nav-height")).toBe("46");
    const previous = container?.querySelector('[data-session-band="previous"]');
    await tick(31 * 60_000);
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
    expect(textOfBand("previous")).toContain("Session one");
    expect(container?.querySelector('[data-session-band="previous"]')).toBe(previous);
    expect(rowElement("chat:c1").getAttribute("data-nav-offset")).toBe("34");
  });

  it("moves an exited terminal into Previous without closing its resident tab", async () => {
    seedSessions([]);
    await mount();
    await act(async () => {
      useSessionsStore
        .getState()
        .addSession(projectScope(PROJECT.id), "terminal-one", { ...LAUNCH, createdAt: NOW });
      useProjectUiStore.setState({
        byProject: {
          [PROJECT.id]: { ...DEFAULT_PROJECT_UI, nav: "home", homeActiveTab: "terminal-one" },
        },
      });
    });
    expect(textOfBand("active")).toContain("Active1");
    expect(rowElement("session:terminal-one").getAttribute("data-nav-height")).toBe("46");
    await act(async () => useSessionsStore.getState().markExited("terminal-one", 0));
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
    expect(textOfBand("previous")).toContain("Shell");
    expect(rowButton("session:terminal-one").dataset.active).toBe("true");
    const resident = useSessionsStore.getState().byOwner[PROJECT.id];
    expect(resident?.tabs).toHaveLength(1);
    expect(resident?.activeSessionId).toBe("terminal-one");
  });

  it("keeps a failed refresh with retained rows visible, then recovers to successful empty", async () => {
    seedSessions([listingRow(chatRecord())]);
    await mount();
    listSessions.mockResolvedValueOnce({ ok: false, error: "db locked" });
    await act(async () => {
      await useProjectSessionsStore.getState().refresh(PROJECT.id);
    });
    expect(textOfBand("active")).toContain("Session one");
    seedSessions([]);
    await act(async () => {
      await useProjectSessionsStore.getState().refresh(PROJECT.id);
    });
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
  });

  it("counts provisional Drafts even when the Previous chat filter is off", async () => {
    seedSessions([]);
    await mount();
    await act(async () => {
      useChatDraftsStore.getState().openProvisional("draft-one", {
        projectId: PROJECT.id,
        ticketId: null,
        operationId: "draft-op",
        title: "First draft",
      });
    });
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
    await act(async () => {
      useChatDraftsStore.getState().setDraft("draft-one", "unsent prompt");
    });
    expect(textOfBand("active")).toContain("Draft · First draft");
    const filterButton = container?.querySelector<HTMLElement>('[aria-label="Filter"]');
    await act(async () => {
      filterButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const chats = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
      (item) => item.textContent === "Chats",
    )!;
    expect(chats).toBeDefined();
    await act(async () => chats.click());
    expect(chats.getAttribute("aria-checked")).toBe("false");
    expect(textOfBand("active")).toContain("Active1");
    expect(textOfBand("active")).toContain("Draft · First draft");
    await act(async () => {
      useChatDraftsStore.setState({ drafts: {} });
    });
    expect(container?.querySelector('[data-session-band="active"]')).toBeNull();
  });

  it("opens a card only once the pointer has rested on a row (350ms), then switches warm (150ms)", async () => {
    seedSessions([
      listingRow(chatRecord()),
      listingRow(chatRecord({ sessionId: "c2", title: "Session two" })),
    ]);
    await mount();

    await pointerOver("chat:c1");
    await tick(300);
    // Passing through a row opens nothing: the dwell is the pointer AT REST.
    expect(card()).toBeNull();

    await tick(60);
    expect(card()).not.toBeNull();
    expect(card()?.textContent).toContain("Session one");

    // Once a card is up, the neighbour opens after the shorter warm rest.
    await pointerOver("chat:c2");
    await tick(150);
    expect(card()?.textContent).toContain("Session two");
  });

  it("dismisses on pointerdown without cancelling the drag that press may start", async () => {
    seedSessions([listingRow(chatRecord())]);
    await mount();
    await pointerOver("chat:c1");
    await tick(350);
    expect(card()).not.toBeNull();

    const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    await act(async () => {
      rowButton("chat:c1").dispatchEvent(down);
    });

    expect(card()).toBeNull();
    // The row is a drag source: a prevented default would refuse the gesture.
    expect(down.defaultPrevented).toBe(false);
    expect(rowButton("chat:c1").getAttribute("draggable")).toBe("true");
  });

  it("reads a Session when its row is opened", async () => {
    seedSessions([listingRow(chatRecord(), NOW - 1_000)]);
    await mount();

    await act(async () => {
      rowButton("chat:c1").click();
    });

    expect(setRead).toHaveBeenCalledWith({ sessionId: "c1", unread: false });
  });

  it("toggles read with U, in both directions", async () => {
    seedSessions([listingRow(chatRecord())]);
    await mount();

    await press("chat:c1", "u");
    expect(setRead).toHaveBeenLastCalledWith({ sessionId: "c1", unread: true });

    await press("chat:c1", "u");
    expect(setRead).toHaveBeenLastCalledWith({ sessionId: "c1", unread: false });
  });

  it("keeps an unread Session in Active however old it is", async () => {
    // Past the 30-minute quiet window: read, it belongs to Previous; unread, it
    // is not done with you (VC-108).
    const old = chatRecord({ lastActivityAt: NOW - 90 * 60_000, createdAt: NOW - 90 * 60_000 });
    seedSessions([listingRow(old)]);
    await mount();

    expect(textOfBand("active")).not.toContain("Session one");
    // It is in Previous, behind the folder its ticket collapses onto (VC-69):
    // the title itself is only drawn once that folder is disclosed.
    expect(rowElement("folder:t3")).not.toBeNull();
    expect(textOfBand("previous")).toContain("1 session");

    seedSessions([listingRow(old, NOW - 60_000)]);
    await act(async () => {
      await useProjectSessionsStore.getState().refresh(PROJECT.id);
    });

    expect(textOfBand("active")).toContain("Session one");
  });

  it("holds the Active order while the pointer is in the band, and lands it on leave", async () => {
    seedSessions([
      listingRow(chatRecord({ sessionId: "c1", title: "One", lastActivityAt: NOW - 1_000 })),
      listingRow(chatRecord({ sessionId: "c2", title: "Two", lastActivityAt: NOW - 2_000 })),
    ]);
    await mount();
    expect(activeRowIds()).toEqual(["chat:c1", "chat:c2"]);

    await pointerOver("chat:c1");
    // A new question on the second row: the rule floats it to the very top.
    seedSessions([
      listingRow(chatRecord({ sessionId: "c1", title: "One", lastActivityAt: NOW - 1_000 })),
      listingRow(
        chatRecord({
          sessionId: "c2",
          title: "Two",
          activity: "waiting",
          waitingOn: "question",
          lastActivityAt: NOW,
        }),
      ),
    ]);
    await act(async () => {
      await useProjectSessionsStore.getState().refresh(PROJECT.id);
    });

    // Nothing moves under the pointer, even though the listing would.
    expect(activeRowIds()).toEqual(["chat:c1", "chat:c2"]);

    // React derives `onPointerLeave` from `pointerout` at its root, so the
    // leave is dispatched as the event the browser actually sends.
    await act(async () => {
      bands().dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    // The bridge's grace: whatever the dwell may have opened closes, and the
    // hold the open card was taking goes with it.
    await tick(600);

    expect(activeRowIds()).toEqual(["chat:c2", "chat:c1"]);
  });

  it("steps folders and their open Sessions in one order, and opens them with the arrows", async () => {
    // Two Sessions on one ticket, both past the window: the Previous band files
    // them under a folder.
    const past = NOW - 90 * 60_000;
    seedSessions([
      listingRow(chatRecord({ sessionId: "c1", title: "One", lastActivityAt: past })),
      listingRow(chatRecord({ sessionId: "c2", title: "Two", lastActivityAt: past - 1_000 })),
    ]);
    await mount();

    const folder = "folder:t3";
    expect(rowElement(folder)).not.toBeNull();
    // Closed: its children are not in the walk at all.
    await press(folder, "ArrowDown");
    expect(document.activeElement).toBe(rowButton(folder));

    await press(folder, "ArrowRight");
    expect(rowButton(folder).getAttribute("aria-expanded")).toBe("true");

    await press(folder, "j");
    expect(document.activeElement).toBe(rowButton("chat:c1"));
    await press("chat:c1", "ArrowDown");
    expect(document.activeElement).toBe(rowButton("chat:c2"));
    await press("chat:c2", "k");
    expect(document.activeElement).toBe(rowButton("chat:c1"));

    // ← on a Session inside a folder returns to the folder that holds it.
    await press("chat:c1", "ArrowLeft");
    expect(document.activeElement).toBe(rowButton(folder));

    await press(folder, "ArrowLeft");
    expect(rowButton(folder).getAttribute("aria-expanded")).toBe("false");
  });

  it("peeks the focused row with Space, and pins it with a second", async () => {
    seedSessions([listingRow(chatRecord())]);
    await mount();

    await press("chat:c1", " ");
    expect(card()).not.toBeNull();
    // Hover leaves focus where it was; only a pin moves it.
    expect(document.activeElement).not.toBe(card());

    await press("chat:c1", " ");
    expect(document.activeElement).toBe(card());
  });
});

/**
 * VC-116 — the Previous band draws its first {@link PREVIOUS_BAND_LIMIT}
 * entries behind a "Show more" row, and never hides the tab in front of you.
 */
describe("the Previous band's cap (VC-116)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });

  afterEach(leaveFakeTimers);

  /** `count` ticketless chats, all past the quiet window, newest first: `c0`… */
  const seedPastChats = (count: number): void =>
    seedSessions(
      Array.from({ length: count }, (_, index) =>
        listingRow(
          chatRecord({
            sessionId: `c${index}`,
            title: `Past ${index}`,
            ticketId: null,
            role: "project",
            bornTicketless: true,
            lastActivityAt: NOW - 90 * 60_000 - index * 1_000,
          }),
        ),
      ),
    );

  const previousRowIds = (): string[] =>
    [
      ...(container?.querySelectorAll<HTMLElement>(
        '[data-session-band="previous"] [data-peek-row]',
      ) ?? []),
    ].map((row) => row.dataset.peekRow ?? "");

  const reachButton = (label: "Show more" | "Show less"): HTMLButtonElement | null =>
    [
      ...(container?.querySelectorAll<HTMLButtonElement>('[data-session-band="previous"] button') ??
        []),
    ].find((button) => button.textContent === label) ?? null;

  async function pressReach(label: "Show more" | "Show less"): Promise<void> {
    const button = reachButton(label);
    if (button === null) throw new Error(`no ${label} button`);
    await act(async () => {
      button.focus();
      button.click();
    });
  }

  it("draws no reach control for a band that fits", async () => {
    seedPastChats(PREVIOUS_BAND_LIMIT);
    await mount();

    expect(previousRowIds()).toHaveLength(PREVIOUS_BAND_LIMIT);
    expect(reachButton("Show more")).toBeNull();
    expect(reachButton("Show less")).toBeNull();
  });

  it("draws the first twenty entries and holds the rest behind Show more", async () => {
    seedPastChats(PREVIOUS_BAND_LIMIT * 2 + 5);
    await mount();

    expect(previousRowIds()).toEqual(
      Array.from({ length: PREVIOUS_BAND_LIMIT }, (_, index) => `chat:c${index}`),
    );
    // The header still counts every Session back there, not the drawn ones.
    expect(
      container?.querySelector('[data-session-band="previous"] [data-band-count]')?.textContent,
    ).toBe(String(PREVIOUS_BAND_LIMIT * 2 + 5));
    expect(reachButton("Show more")).not.toBeNull();
    expect(reachButton("Show less")).toBeNull();
  });

  it("draws its reach actions as the shared ghost sm Button, restating none of its scale", async () => {
    seedPastChats(PREVIOUS_BAND_LIMIT * 2 + 5);
    await mount();
    await pressReach("Show more");

    for (const label of ["Show more", "Show less"] as const) {
      const button = reachButton(label);
      expect(button?.dataset.slot).toBe("button");
      expect(button?.dataset.variant).toBe("ghost");
      expect(button?.dataset.size).toBe("sm");
      // The control scale owns height, type and the icon gap; the band only
      // mutes the ink.
      const classes = button?.className.split(/\s+/) ?? [];
      expect(classes).toContain("text-muted-foreground");
      expect(classes).not.toContain("h-6");
      expect(classes).not.toContain("gap-1.5");
      expect(classes).not.toContain("w-auto");
      expect(classes).not.toContain("text-sm");
      expect(button?.closest('[data-sidebar="menu-button"]')).toBeNull();
    }
  });

  it("widens a page at a time, and collapses back to the cap, keeping focus in the band", async () => {
    seedPastChats(PREVIOUS_BAND_LIMIT * 2 + 5);
    await mount();

    await pressReach("Show more");
    expect(previousRowIds()).toHaveLength(PREVIOUS_BAND_LIMIT * 2);
    expect(document.activeElement).toBe(reachButton("Show more"));
    expect(reachButton("Show less")).not.toBeNull();

    // The last page: nothing is left to show, so its button goes and focus
    // moves to the one beside it rather than falling out of the sidebar.
    await pressReach("Show more");
    expect(previousRowIds()).toHaveLength(PREVIOUS_BAND_LIMIT * 2 + 5);
    expect(reachButton("Show more")).toBeNull();
    expect(document.activeElement).toBe(reachButton("Show less"));

    await pressReach("Show less");
    expect(previousRowIds()).toHaveLength(PREVIOUS_BAND_LIMIT);
    expect(reachButton("Show less")).toBeNull();
    expect(document.activeElement).toBe(reachButton("Show more"));
  });

  /** Puts ticketless chat `c{index}` in front of you, as Home's active tab. */
  const selectHomeChat = (index: number): void => {
    useProjectUiStore.setState({
      byProject: {
        [PROJECT.id]: {
          ...DEFAULT_PROJECT_UI,
          nav: "home",
          homeActiveTab: chatTabId(`c${index}`),
        },
      },
    });
  };

  it("walks the arrow keys over the drawn rows, straight onto a pinned one past the cap", async () => {
    seedPastChats(PREVIOUS_BAND_LIMIT + 10);
    const pinned = `chat:c${PREVIOUS_BAND_LIMIT + 6}`;
    selectHomeChat(PREVIOUS_BAND_LIMIT + 6);
    await mount();

    // The next row in the band's FULL order is c20, which is behind Show more;
    // the next DRAWN row is the pinned one.
    await press(`chat:c${PREVIOUS_BAND_LIMIT - 1}`, "ArrowDown");
    expect(document.activeElement).toBe(rowButton(pinned));
  });

  it("still draws the Session in front of you when it ranks past the cap", async () => {
    seedPastChats(PREVIOUS_BAND_LIMIT + 10);
    const selected = PREVIOUS_BAND_LIMIT + 6;
    selectHomeChat(selected);
    await mount();

    const drawn = previousRowIds();
    expect(drawn).toHaveLength(PREVIOUS_BAND_LIMIT + 1);
    expect(drawn.at(-1)).toBe(`chat:c${selected}`);
    expect(rowButton(`chat:c${selected}`).dataset.active).toBe("true");
    expect(reachButton("Show more")).not.toBeNull();
  });
});

describe("ActiveSessions attention signals (VC-1078)", () => {
  const withReview = (): Ticket[] => [
    ticket("t1", "needs_review", 0),
    ticket("t2", "todo", 1),
    ticket("t3", "doing", 0),
  ];

  it("re-reads only for a refresh that could move a shown signal", async () => {
    useBoardStore.getState().hydrate({ [PROJECT.id]: withReview() }, { [PROJECT.id]: [] });
    await mount();
    expect(latestSignals).toHaveBeenCalledTimes(1);

    // A wholesale hydrate that left the Needs Review column as it was.
    await act(async () => {
      useBoardStore.getState().hydrate({ [PROJECT.id]: withReview() }, { [PROJECT.id]: [] });
    });
    expect(latestSignals).toHaveBeenCalledTimes(1);

    // Changes that provably write no Session signal this band shows.
    for (const change of [
      { kind: "comment" as const },
      { kind: "worktree" as const },
      { kind: "retention" as const },
      { projectId: "another-project" },
      { ticketId: "t2", projectId: PROJECT.id },
    ]) {
      await act(async () => {
        useBoardStore.getState().notePlanningChange(change);
      });
    }
    expect(latestSignals).toHaveBeenCalledTimes(1);

    // Untargeted, or naming the ticket in review: either may have moved one.
    await act(async () => {
      useBoardStore.getState().notePlanningChange({});
    });
    expect(latestSignals).toHaveBeenCalledTimes(2);
    await act(async () => {
      useBoardStore.getState().notePlanningChange({ ticketId: "t1", kind: "ticket" });
    });
    expect(latestSignals).toHaveBeenCalledTimes(3);
  });
});

it("selects without navigation, ranges, selects all and clears, with existing read commands in bulk", async () => {
  // Distinct activity times pin the row order (c1, c2, c3); identical timestamps
  // could straddle a millisecond and reorder the shift-click range.
  const now = Date.now();
  seedSessions(
    ["c1", "c2", "c3"].map((sessionId, index) =>
      listingRow(
        chatRecord({
          sessionId,
          title: `Session ${sessionId}`,
          lastActivityAt: now - index * 1_000,
          createdAt: now - index * 1_000,
        }),
      ),
    ),
  );
  await mount();
  const click = async (id: string, init: MouseEventInit) =>
    act(async () =>
      rowButton(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })),
    );
  await click("chat:c1", { metaKey: true });
  await click("chat:c3", { shiftKey: true });
  expect(setRead).not.toHaveBeenCalled();
  await act(async () =>
    rowButton("chat:c1").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 30, clientY: 30 }),
    ),
  );
  const bulk = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (node) => node.textContent === "Mark 3 sessions as read",
  );
  expect(bulk).toBeDefined();
  await act(async () => bulk!.click());
  for (const id of ["c1", "c2", "c3"])
    expect(setRead).toHaveBeenCalledWith({ sessionId: id, unread: false });
  await act(async () =>
    rowButton("chat:c1").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  setRead.mockClear();
  await act(async () =>
    rowButton("chat:c1").dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }),
    ),
  );
  await act(async () =>
    rowButton("chat:c1").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })),
  );
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].some(
      (node) => node.textContent === "Mark 3 sessions as unread",
    ),
  ).toBe(true);
});

it("mounts only the source-list viewport and moves keyboard focus across its window boundary", async () => {
  const now = Date.now();
  seedSessions(
    Array.from({ length: 1000 }, (_, i) =>
      listingRow(
        chatRecord({
          sessionId: `c${i}`,
          ticketId: null,
          role: "project",
          createdAt: now - i,
          lastActivityAt: now - i,
        }),
      ),
    ),
  );
  const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-session-bands"))
        return new DOMRect(
          0,
          -(this.closest<HTMLElement>('[data-slot="sidebar-content"]')?.scrollTop ?? 0),
          240,
          48000,
        );
      return rect.call(this);
    });
  try {
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () =>
      root!.render(
        <SidebarProvider>
          <div data-slot="sidebar-content">
            <ActiveSessions project={PROJECT} visible />
          </div>
        </SidebarProvider>,
      ),
    );
    const ids = activeRowIds();
    expect(ids.length).toBeLessThan(25);
    expect(ids.length).toBeGreaterThan(10);
    const last = ids.at(-1)!;
    await press(last, "ArrowDown");
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    const focused = document.activeElement?.closest<HTMLElement>("[data-peek-row]");
    expect(focused).not.toBeNull();
    expect(focused?.dataset.peekRow).not.toBe(last);
    expect(activeRowIds().length).toBeLessThan(30);
  } finally {
    h.mockRestore();
    bounds.mockRestore();
  }
});
