import { describe, expect, it, vi } from "vitest";
import {
	ENTRY_PAGE_LIMIT,
	MESSAGE_PAGE_LIMIT,
	RpcHistoryCancelledError,
	RpcHistoryError,
	readEntryHistory,
	readMessageHistory,
	type GetEntriesCommand,
	type GetMessagesPageCommand,
	type MessageHistoryProgress,
} from "./rpc-history.js";

function makeEntry(
	id: string,
	parentId: string | null,
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2027-01-02T00:00:00.000Z",
		...extra,
	};
}

describe("readEntryHistory", () => {
	it("pages short multibyte windows and assembles chronological order without prepending", async () => {
		const commands: GetEntriesCommand[] = [];
		const responses = [
			{
				entries: [
					makeEntry("e3", "e2", { text: "日本語テスト 🚀", blob: "discard-3" }),
					makeEntry("e4", "e3", { text: "éàü中文", blob: "discard-4" }),
				],
				leafId: "e4",
				hasMore: true,
			},
			{
				entries: [
					makeEntry("e1", null, { text: "root 🌍", blob: "discard-1" }),
					makeEntry("e2", "e1", { text: "second 漢字", blob: "discard-2" }),
				],
				leafId: "e4",
				hasMore: false,
			},
		];

		let idx = 0;
		const result = await readEntryHistory(
			async (cmd) => {
				commands.push(cmd);
				return responses[idx++];
			},
			true,
			() => true,
			(entry) => ({ id: entry.id as string, text: entry.text as string }),
		);

		expect(commands).toEqual([
			{ type: "get_entries", limit: ENTRY_PAGE_LIMIT },
			{ type: "get_entries", limit: ENTRY_PAGE_LIMIT, before: "e3" },
		]);
		expect(result.leafId).toBe("e4");
		expect(result.truncatedIds.size).toBe(0);
		expect(result.entries).toEqual([
			{ id: "e1", text: "root 🌍" },
			{ id: "e2", text: "second 漢字" },
			{ id: "e3", text: "日本語テスト 🚀" },
			{ id: "e4", text: "éàü中文" },
		]);
	});

	it("handles truncated singleton between intact windows, stripping remaining bytes and continuing", async () => {
		const commands: GetEntriesCommand[] = [];
		const seenByProject: Record<string, unknown>[] = [];
		const responses = [
			{
				entries: [makeEntry("e4", "e3", { payload: "intact-newest" })],
				leafId: "e4",
				hasMore: true,
			},
			{
				entries: [
					makeEntry("e3", "e2", {
						payload: "corrupted-partial-bytes-should-never-reach-project",
						extra: 123,
					}),
				],
				leafId: "e4",
				hasMore: true,
				truncated: true,
			},
			{
				entries: [
					makeEntry("e1", null, { payload: "intact-root" }),
					makeEntry("e2", "e1", { payload: "intact-second" }),
				],
				leafId: "e4",
				hasMore: false,
			},
		];

		let idx = 0;
		const result = await readEntryHistory(
			async (cmd) => {
				commands.push(cmd);
				return responses[idx++];
			},
			true,
			() => true,
			(entry) => {
				seenByProject.push({ ...entry });
				return entry;
			},
		);

		expect(commands).toEqual([
			{ type: "get_entries", limit: ENTRY_PAGE_LIMIT },
			{ type: "get_entries", limit: ENTRY_PAGE_LIMIT, before: "e4" },
			{ type: "get_entries", limit: ENTRY_PAGE_LIMIT, before: "e3" },
		]);
		expect(result.leafId).toBe("e4");
		expect(result.truncatedIds).toEqual(new Set(["e3"]));
		expect(result.entries.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4"]);

		// Verify truncated entry only retained { type, id, parentId, timestamp }
		const projectedTruncated = seenByProject.find((e) => e.id === "e3");
		expect(projectedTruncated).toEqual({
			type: "message",
			id: "e3",
			parentId: "e2",
			timestamp: "2027-01-02T00:00:00.000Z",
		});
		expect(Object.keys(projectedTruncated!)).toEqual(["type", "id", "parentId", "timestamp"]);
	});

	it("handles empty tree with leafId: null", async () => {
		const result = await readEntryHistory(
			async () => ({ entries: [], leafId: null, hasMore: false }),
			true,
			() => true,
			(entry) => entry,
		);

		expect(result.entries).toEqual([]);
		expect(result.leafId).toBeNull();
		expect(result.truncatedIds.size).toBe(0);
	});

	it("supports unpaged mode with a single plain get_entries command and no unbounded retry", async () => {
		const commands: GetEntriesCommand[] = [];
		const result = await readEntryHistory(
			async (cmd) => {
				commands.push(cmd);
				return {
					entries: [makeEntry("e1", null), makeEntry("e2", "e1")],
					leafId: "e2",
				};
			},
			false,
			() => true,
			(entry) => entry.id as string,
		);

		expect(commands).toEqual([{ type: "get_entries" }]);
		expect(result.entries).toEqual(["e1", "e2"]);
		expect(result.leafId).toBe("e2");

		// Error in unpaged mode propagates immediately without retrying
		const failingRequest = vi.fn(async () => {
			throw new Error("rpc failure");
		});
		await expect(
			readEntryHistory(failingRequest, false, () => true, (e) => e),
		).rejects.toThrow("rpc failure");
		expect(failingRequest).toHaveBeenCalledTimes(1);
	});

	it("rejects leafId drift across pages", async () => {
		let page = 0;
		await expect(
			readEntryHistory(
				async () =>
					page++ === 0
						? { entries: [makeEntry("e2", "e1")], leafId: "e2", hasMore: true }
						: { entries: [makeEntry("e1", null)], leafId: "e3", hasMore: false },
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("rejects invalid page fields and unknown_before", async () => {
		// Non-singleton truncated page
		await expect(
			readEntryHistory(
				async () => ({
					entries: [makeEntry("e1", null), makeEntry("e2", "e1")],
					leafId: "e2",
					hasMore: false,
					truncated: true,
				}),
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);

		// Missing boolean hasMore in paged mode
		await expect(
			readEntryHistory(
				async () => ({ entries: [makeEntry("e1", null)], leafId: "e1" }),
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);

		// unknown_before error payload
		await expect(
			readEntryHistory(
				async () => ({ error: "unknown_before" }),
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("rejects duplicate IDs", async () => {
		let page = 0;
		await expect(
			readEntryHistory(
				async () =>
					page++ === 0
						? { entries: [makeEntry("e2", "e1")], leafId: "e2", hasMore: true }
						: { entries: [makeEntry("e2", null)], leafId: "e2", hasMore: false },
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("rejects empty continuations and nonprogress", async () => {
		let page = 0;
		await expect(
			readEntryHistory(
				async () =>
					page++ === 0
						? { entries: [makeEntry("e2", "e1")], leafId: "e2", hasMore: true }
						: { entries: [], leafId: "e2", hasMore: false },
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);

		await expect(
			readEntryHistory(
				async () => ({ entries: [], leafId: "e1", hasMore: true }),
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("rejects cycles and missing required ancestors", async () => {
		// 2-node cycle: e1 -> e2 -> e1
		await expect(
			readEntryHistory(
				async () => ({
					entries: [makeEntry("e1", "e2"), makeEntry("e2", "e1")],
					leafId: "e2",
					hasMore: false,
				}),
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);

		// Missing ancestor: e2 -> e1 (e1 missing)
		await expect(
			readEntryHistory(
				async () => ({
					entries: [makeEntry("e2", "e1")],
					leafId: "e2",
					hasMore: false,
				}),
				true,
				() => true,
				(e) => e,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("cancels cleanly between pages when current() becomes false", async () => {
		let active = true;
		const request = vi.fn(async () => {
			active = false;
			return {
				entries: [makeEntry("e2", "e1")],
				leafId: "e2",
				hasMore: true,
			};
		});

		await expect(
			readEntryHistory(request, true, () => active, (e) => e),
		).rejects.toThrow(RpcHistoryCancelledError);
		expect(request).toHaveBeenCalledTimes(1);
	});
});

describe("readMessageHistory", () => {
	it("pages chronologically, echoes opaque nextCursor, and reports progress", async () => {
		const commands: GetMessagesPageCommand[] = [];
		const progress: MessageHistoryProgress[] = [];
		const responses = [
			{
				messages: [{ id: 1 }, { id: 2 }],
				totalMessages: 4,
				hasMore: true,
				nextCursor: "opaque-cursor-abc==",
			},
			{
				messages: [{ id: 3 }],
				totalMessages: 4,
				hasMore: true,
				nextCursor: "opaque-cursor-def==",
			},
			{
				messages: [{ id: 4 }],
				totalMessages: 4,
				hasMore: false,
				nextCursor: null,
			},
		];

		let idx = 0;
		const result = await readMessageHistory(
			async (cmd) => {
				commands.push(cmd);
				return responses[idx++];
			},
			() => true,
			(p) => progress.push(p),
		);

		expect(commands).toEqual([
			{ type: "get_messages_page", limit: MESSAGE_PAGE_LIMIT },
			{ type: "get_messages_page", limit: MESSAGE_PAGE_LIMIT, cursor: "opaque-cursor-abc==" },
			{ type: "get_messages_page", limit: MESSAGE_PAGE_LIMIT, cursor: "opaque-cursor-def==" },
		]);
		expect(result).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
		expect(progress).toEqual([
			{ loaded: 2, total: 4 },
			{ loaded: 3, total: 4 },
			{ loaded: 4, total: 4 },
		]);
	});

	it("handles empty message history with totalMessages: 0", async () => {
		const progress: MessageHistoryProgress[] = [];
		const result = await readMessageHistory(
			async () => ({ messages: [], totalMessages: 0, hasMore: false }),
			() => true,
			(p) => progress.push(p),
		);

		expect(result).toEqual([]);
		expect(progress).toEqual([{ loaded: 0, total: 0 }]);
	});

	it("rejects exact final count mismatch", async () => {
		await expect(
			readMessageHistory(
				async () => ({
					messages: [{ id: 1 }],
					totalMessages: 3,
					hasMore: false,
				}),
				() => true,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("rejects totalMessages drift and invalid totalMessages", async () => {
		let page = 0;
		await expect(
			readMessageHistory(
				async () =>
					page++ === 0
						? { messages: [{ id: 1 }], totalMessages: 2, hasMore: true, nextCursor: "c1" }
						: { messages: [{ id: 2 }], totalMessages: 3, hasMore: false },
				() => true,
			),
		).rejects.toThrow(RpcHistoryError);

		await expect(
			readMessageHistory(
				async () => ({ messages: [], totalMessages: -1, hasMore: false }),
				() => true,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("rejects invalid, empty, or duplicate cursors and zero-message nonprogress", async () => {
		// Empty cursor with hasMore: true
		await expect(
			readMessageHistory(
				async () => ({ messages: [{ id: 1 }], totalMessages: 2, hasMore: true, nextCursor: "" }),
				() => true,
			),
		).rejects.toThrow(RpcHistoryError);

		// Duplicate cursor
		let page = 0;
		await expect(
			readMessageHistory(
				async () =>
					page++ === 0
						? { messages: [{ id: 1 }], totalMessages: 3, hasMore: true, nextCursor: "same" }
						: { messages: [{ id: 2 }], totalMessages: 3, hasMore: true, nextCursor: "same" },
				() => true,
			),
		).rejects.toThrow(RpcHistoryError);

		// Nonprogress: 0 messages with hasMore: true
		await expect(
			readMessageHistory(
				async () => ({ messages: [], totalMessages: 2, hasMore: true, nextCursor: "c1" }),
				() => true,
			),
		).rejects.toThrow(RpcHistoryError);
	});

	it("cancels cleanly between pages", async () => {
		let active = true;
		const request = vi.fn(async () => {
			active = false;
			return {
				messages: [{ id: 1 }],
				totalMessages: 2,
				hasMore: true,
				nextCursor: "c1",
			};
		});

		await expect(readMessageHistory(request, () => active)).rejects.toThrow(
			RpcHistoryCancelledError,
		);
		expect(request).toHaveBeenCalledTimes(1);
	});
});
