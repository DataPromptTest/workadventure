import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditMapCommandMessage } from "@workadventure/messages";
import type { RoomConnection } from "../../../../../src/front/Connection/RoomConnection";
import type { GameScene } from "../../../../../src/front/Phaser/Game/GameScene";
import { MapEditorModeManager } from "../../../../../src/front/Phaser/Game/MapEditor/MapEditorModeManager";

const { FakeTool } = vi.hoisted(() => ({
    FakeTool: class {
        subscribeToGameMapFrontWrapperEvents = vi.fn();
        handleIncomingCommandMessage = vi.fn(() => Promise.resolve());
        destroy = vi.fn();
        update = vi.fn();
        clear = vi.fn();
        activate = vi.fn();
        handleKeyDownEvent = vi.fn();
    },
}));

vi.mock("@sentry/svelte", () => ({
    captureException: vi.fn(),
}));

vi.mock("@workadventure/map-editor", () => ({
    UpdateWAMSettingCommand: class UpdateWAMSettingCommand {},
}));

vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/AreaEditorTool", () => ({ AreaEditorTool: FakeTool }));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/EntityEditorTool", () => ({
    EntityEditorTool: FakeTool,
}));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/FloorEditorTool", () => ({ FloorEditorTool: FakeTool }));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/WAMSettingsEditorTool", () => ({
    WAMSettingsEditorTool: FakeTool,
}));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/TrashEditorTool", () => ({ TrashEditorTool: FakeTool }));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/ExplorerTool", () => ({ ExplorerTool: FakeTool }));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Tools/CloseTool", () => ({ CloseTool: FakeTool }));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Commands/Area/UpdateAreaFrontCommand", () => ({
    UpdateAreaFrontCommand: FakeTool,
}));
vi.mock("../../../../../src/front/Phaser/Game/MapEditor/Commands/Entity/UpdateEntityFrontCommand", () => ({
    UpdateEntityFrontCommand: FakeTool,
}));

vi.mock("../../../../../src/front/Stores/MapEditorStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        mapEditorModeStore: writable(false),
        mapEditorSelectedToolStore: writable(undefined),
        mapEditorAskToClaimPersonalAreaStore: writable(undefined),
    };
});

vi.mock("../../../../../src/front/Stores/MenuStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        mapEditorActivated: writable(false),
        mapEditorActivatedForThematics: writable(false),
    };
});

vi.mock("../../../../../src/front/Stores/PersonalDeskStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isInsidePersonalAreaStore: writable(false),
        personalAreaDataStore: writable(null),
    };
});

vi.mock("../../../../../src/front/Connection/LocalUserStore", () => ({
    localUserStore: { getLocalUser: () => undefined },
}));

vi.mock("../../../../../src/front/Phaser/Game/GameManager", () => ({
    gameManager: {},
}));

vi.mock("../../../../../src/front/Administration/AnalyticsClient", () => ({
    analyticsClient: { trackAdminEvent: vi.fn() },
}));

vi.mock("../../../../../src/front/Stores/ErrorStore", () => ({
    warningMessageStore: { addWarningMessage: vi.fn() },
}));

vi.mock("../../../../../src/i18n/i18n-svelte", async () => {
    const { writable } = await import("svelte/store");
    return {
        default: writable({
            mapEditor: { map: { editionFailed: () => "edition failed" } },
            area: { personalArea: { claimDescription: () => "claim" } },
        }),
    };
});

type EditorCommand = Parameters<MapEditorModeManager["executeCommand"]>[0];
type CommandKind = "do" | "undo";
type ManagerState = { currentCommandIndex: number; localCommandsHistory: EditorCommand[] };

function createCommand(id: string, runs: string[], kind: CommandKind = "do"): EditorCommand {
    return {
        commandId: id,
        execute: vi.fn(() => {
            runs.push(`${kind}:${id}`);
            return Promise.resolve();
        }),
        emitEvent: vi.fn(),
        getUndoCommand: () => createCommand(id, runs, kind === "do" ? "undo" : "do"),
    };
}

function acknowledge(id: string): EditMapCommandMessage {
    const message = { id } as EditMapCommandMessage;
    return message;
}

function reject(id: string): EditMapCommandMessage {
    return {
        id,
        editMapMessage: {
            message: { $case: "errorCommandMessage", errorCommandMessage: { reason: "refused" } },
        },
    } as unknown as EditMapCommandMessage;
}

const flush = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });

describe("MapEditorModeManager rejected pending commands", () => {
    let manager: MapEditorModeManager | undefined;
    let messageHandlers: Array<(message: EditMapCommandMessage) => void>;
    let runs: string[];

    const createManager = (): MapEditorModeManager => {
        const connection = {
            editMapCommandMessageStream: {
                subscribe: (handler: (message: EditMapCommandMessage) => void) => {
                    messageHandlers.push(handler);
                    return { unsubscribe: vi.fn() };
                },
            },
        };
        const wrapper = {
            initializedPromise: { promise: Promise.resolve() },
            getEntitiesManager: () => undefined,
        };
        const scene = {
            connection,
            getGameMapFrontWrapper: () => wrapper,
            getGameMap: () => ({ getWamFile: () => undefined }),
        } as unknown as GameScene;
        const created = new MapEditorModeManager(scene);
        created.subscribeToRoomConnection(connection as unknown as RoomConnection);
        manager = created;
        return created;
    };

    const sendServerMessage = (message: EditMapCommandMessage): void => {
        for (const handler of messageHandlers) {
            handler(message);
        }
    };

    const stateOf = (target: MapEditorModeManager): ManagerState => target as unknown as ManagerState;
    const historyIds = (target: MapEditorModeManager): string[] =>
        stateOf(target).localCommandsHistory.map((command) => command.commandId);

    beforeEach(() => {
        messageHandlers = [];
        runs = [];
    });

    afterEach(() => {
        manager?.destroy();
        manager = undefined;
        messageHandlers = [];
        runs = [];
        vi.clearAllMocks();
    });

    it("removes a rejected execute from the history and moves the cursor back", async () => {
        const editor = createManager();
        await editor.executeCommand(createCommand("a", runs));

        sendServerMessage(reject("a"));
        await flush();

        expect(runs).toEqual(["do:a", "undo:a"]);
        expect(historyIds(editor)).toEqual([]);
        expect(stateOf(editor).currentCommandIndex).toBe(-1);
    });

    it("keeps the history and moves the cursor forward when an undo is rejected", async () => {
        const editor = createManager();
        await editor.executeCommand(createCommand("a", runs));
        sendServerMessage(acknowledge("a"));
        await flush();
        await editor.undoCommand();

        sendServerMessage(reject("a"));
        await flush();

        expect(runs).toEqual(["do:a", "undo:a", "do:a"]);
        expect(historyIds(editor)).toEqual(["a"]);
        expect(stateOf(editor).currentCommandIndex).toBe(0);
    });

    it("keeps the history and moves the cursor back when a redo is rejected", async () => {
        const editor = createManager();
        await editor.executeCommand(createCommand("a", runs));
        sendServerMessage(acknowledge("a"));
        await flush();
        await editor.undoCommand();
        sendServerMessage(acknowledge("a"));
        await flush();
        await editor.redoCommand();

        sendServerMessage(reject("a"));
        await flush();

        expect(runs).toEqual(["do:a", "undo:a", "do:a", "undo:a"]);
        expect(historyIds(editor)).toEqual(["a"]);
        expect(stateOf(editor).currentCommandIndex).toBe(-1);
    });

    it("reverts several pending commands newest first and keeps the cursor consistent", async () => {
        const editor = createManager();
        await editor.executeCommand(createCommand("a", runs));
        await editor.executeCommand(createCommand("b", runs));
        await editor.undoCommand();

        sendServerMessage(reject("b"));
        await flush();

        expect(runs.slice(3)).toEqual(["do:b", "undo:b", "undo:a"]);
        expect(historyIds(editor)).toEqual([]);
        expect(stateOf(editor).currentCommandIndex).toBe(-1);
    });
});
