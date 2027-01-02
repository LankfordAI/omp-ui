export const ENTRY_PAGE_LIMIT = 100;
export const MESSAGE_PAGE_LIMIT = 100;

export interface GetEntriesCommand {
  type: "get_entries";
  limit?: number;
  before?: string;
  [key: string]: unknown;
}

export interface GetMessagesPageCommand {
  type: "get_messages_page";
  limit: number;
  cursor?: string;
  [key: string]: unknown;
}

export interface TruncatedEntryStub {
	type: string;
	id: string;
	parentId: string | null;
	timestamp: string;
}

export interface EntryHistoryResult<T> {
	entries: T[];
	leafId: string | null;
	truncatedIds: Set<string>;
}

export interface MessageHistoryProgress {
	loaded: number;
	total: number;
}

export class RpcHistoryCancelledError extends Error {
	constructor(message = "RPC history read cancelled") {
		super(message);
		this.name = "RpcHistoryCancelledError";
	}
}

export class RpcHistoryError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "RpcHistoryError";
		this.code = code;
	}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function assertCurrent(current: () => boolean): void {
	if (!current()) {
		throw new RpcHistoryCancelledError();
	}
}

function validateLeafId(value: unknown): string | null {
	if (value === null) return null;
	if (isNonEmptyString(value)) return value;
	throw new RpcHistoryError("invalid_page", "Invalid leafId in get_entries response");
}

function validateEntryMeta(
	raw: unknown,
	truncated: boolean,
): { id: string; parentId: string | null; projectedInput: Record<string, unknown> } {
	if (!isPlainObject(raw)) {
		throw new RpcHistoryError("invalid_entry", "Entry in get_entries response must be an object");
	}
	if (!isNonEmptyString(raw.id)) {
		throw new RpcHistoryError("invalid_entry", "Entry id must be a non-empty string");
	}
	const parentId = raw.parentId;
	if (parentId !== null && !isNonEmptyString(parentId)) {
		throw new RpcHistoryError("invalid_entry", `Entry ${raw.id} has invalid parentId`);
	}

	if (truncated) {
		if (typeof raw.type !== "string" || typeof raw.timestamp !== "string") {
			throw new RpcHistoryError(
				"invalid_entry",
				`Truncated entry ${raw.id} must include string type and timestamp`,
			);
		}
		const stub: TruncatedEntryStub = {
			type: raw.type,
			id: raw.id,
			parentId,
			timestamp: raw.timestamp,
		};
		return {
			id: raw.id,
			parentId,
			projectedInput: stub as unknown as Record<string, unknown>,
		};
	}

	return {
		id: raw.id,
		parentId,
		projectedInput: raw,
	};
}

function validateTreeIntegrity(
	parentById: Map<string, string | null>,
	leafId: string | null,
): void {
	if (leafId === null) {
		if (parentById.size > 0) {
			throw new RpcHistoryError("invalid_tree", "Empty tree (leafId: null) cannot contain entries");
		}
		return;
	}

	if (!parentById.has(leafId)) {
		throw new RpcHistoryError("missing_ancestor", `Pinned leafId ${leafId} is missing from entries`);
	}

	// Verify all required ancestors exist and no cycles exist.
	// State: 1 = visiting, 2 = visited.
	const state = new Map<string, number>();

	for (const id of parentById.keys()) {
		if (state.get(id) === 2) continue;

		const path: string[] = [];
		let cursor: string | null = id;

		while (cursor !== null) {
			const cursorState = state.get(cursor);
			if (cursorState === 2) break;
			if (cursorState === 1) {
				throw new RpcHistoryError("cycle", `Cycle detected in entry history at ${cursor}`);
			}
			if (!parentById.has(cursor)) {
				throw new RpcHistoryError("missing_ancestor", `Missing required ancestor ${cursor}`);
			}
			state.set(cursor, 1);
			path.push(cursor);
			cursor = parentById.get(cursor) ?? null;
		}

		for (let i = 0; i < path.length; i++) {
			state.set(path[i], 2);
		}
	}
}

export async function readEntryHistory<T>(
	request: (command: GetEntriesCommand) => Promise<unknown>,
	paged: boolean,
	current: () => boolean,
	project: (entry: Record<string, unknown>) => T,
): Promise<EntryHistoryResult<T>> {
	const pages: T[][] = [];
	const parentById = new Map<string, string | null>();
	const truncatedIds = new Set<string>();
	const requestedBefore = new Set<string>();

	let pinnedLeafId: string | null | undefined;
	let before: string | undefined;
	let pageIndex = 0;

	while (true) {
		assertCurrent(current);

		const command: GetEntriesCommand = paged
			? before !== undefined
				? { type: "get_entries", limit: ENTRY_PAGE_LIMIT, before }
				: { type: "get_entries", limit: ENTRY_PAGE_LIMIT }
			: { type: "get_entries" };

		const rawData = await request(command);
		assertCurrent(current);

		if (!isPlainObject(rawData)) {
			throw new RpcHistoryError("invalid_page", "get_entries response must be an object");
		}
		if (rawData.error === "unknown_before") {
			throw new RpcHistoryError("unknown_before", "Server rejected before cursor with unknown_before");
		}
		if (!Array.isArray(rawData.entries)) {
			throw new RpcHistoryError("invalid_page", "get_entries response entries must be an array");
		}

		const leafId = validateLeafId(rawData.leafId);
		if (pageIndex === 0) {
			pinnedLeafId = leafId;
		} else if (leafId !== pinnedLeafId) {
			throw new RpcHistoryError(
				"leaf_drift",
				`leafId drifted from ${String(pinnedLeafId)} to ${String(leafId)}`,
			);
		}

		let hasMore = false;
		if (paged) {
			if (typeof rawData.hasMore !== "boolean") {
				throw new RpcHistoryError("invalid_page", "Paged get_entries response requires boolean hasMore");
			}
			hasMore = rawData.hasMore;
		} else if (rawData.hasMore !== undefined && rawData.hasMore !== false) {
			throw new RpcHistoryError("invalid_page", "Unpaged get_entries response cannot have hasMore: true");
		}

		const truncated = rawData.truncated === true;
		if (rawData.truncated !== undefined && typeof rawData.truncated !== "boolean") {
			throw new RpcHistoryError("invalid_page", "get_entries response truncated must be a boolean");
		}
		if (truncated && rawData.entries.length !== 1) {
			throw new RpcHistoryError(
				"invalid_page",
				`Truncated get_entries page must be a singleton, received ${rawData.entries.length} entries`,
			);
		}

		if (pageIndex > 0 && rawData.entries.length === 0) {
			throw new RpcHistoryError("empty_continuation", "Continuation page returned zero entries");
		}
		if (rawData.entries.length === 0 && hasMore) {
			throw new RpcHistoryError("nonprogress", "Empty page cannot specify hasMore: true");
		}

		const projectedPage: T[] = new Array(rawData.entries.length);
		let firstEntryId: string | undefined;

		for (let i = 0; i < rawData.entries.length; i++) {
			const { id, parentId, projectedInput } = validateEntryMeta(rawData.entries[i], truncated);
			if (parentById.has(id)) {
				throw new RpcHistoryError("duplicate_id", `Duplicate entry id ${id}`);
			}
			parentById.set(id, parentId);
			if (truncated) {
				truncatedIds.add(id);
			}
			if (i === 0) {
				firstEntryId = id;
			}
			projectedPage[i] = project(projectedInput);
		}

		pages.push(projectedPage);
		pageIndex++;

		if (!paged || !hasMore) {
			break;
		}

		if (firstEntryId === undefined || requestedBefore.has(firstEntryId)) {
			throw new RpcHistoryError("nonprogress", "Paged get_entries failed to advance before cursor");
		}
		requestedBefore.add(firstEntryId);
		before = firstEntryId;
	}

	const finalLeafId = pinnedLeafId ?? null;
	validateTreeIntegrity(parentById, finalLeafId);

	const entries: T[] = [];
	for (let p = pages.length - 1; p >= 0; p--) {
		const page = pages[p];
		for (let i = 0; i < page.length; i++) {
			entries.push(page[i]);
		}
	}

	return {
		entries,
		leafId: finalLeafId,
		truncatedIds,
	};
}

export async function readMessageHistory(
	request: (command: GetMessagesPageCommand) => Promise<unknown>,
	current: () => boolean,
	onProgress?: (progress: MessageHistoryProgress) => void,
): Promise<unknown[]> {
	const messages: unknown[] = [];
	const seenCursors = new Set<string>();

	let pinnedTotal: number | undefined;
	let cursor: string | undefined;

	while (true) {
		assertCurrent(current);

		const command: GetMessagesPageCommand =
			cursor !== undefined
				? { type: "get_messages_page", limit: MESSAGE_PAGE_LIMIT, cursor }
				: { type: "get_messages_page", limit: MESSAGE_PAGE_LIMIT };

		const rawData = await request(command);
		assertCurrent(current);

		if (!isPlainObject(rawData)) {
			throw new RpcHistoryError("invalid_page", "get_messages_page response must be an object");
		}
		if (!Array.isArray(rawData.messages)) {
			throw new RpcHistoryError("invalid_page", "get_messages_page response messages must be an array");
		}
		if (
			typeof rawData.totalMessages !== "number" ||
			!Number.isSafeInteger(rawData.totalMessages) ||
			rawData.totalMessages < 0
		) {
			throw new RpcHistoryError(
				"invalid_page",
				"get_messages_page totalMessages must be a nonnegative safe integer",
			);
		}
		if (typeof rawData.hasMore !== "boolean") {
			throw new RpcHistoryError("invalid_page", "get_messages_page hasMore must be a boolean");
		}

		if (pinnedTotal === undefined) {
			pinnedTotal = rawData.totalMessages;
		} else if (rawData.totalMessages !== pinnedTotal) {
			throw new RpcHistoryError(
				"total_drift",
				`totalMessages drifted from ${pinnedTotal} to ${rawData.totalMessages}`,
			);
		}

		const hasMore = rawData.hasMore;
		let nextCursor: string | undefined;

		if (hasMore) {
			if (!isNonEmptyString(rawData.nextCursor)) {
				throw new RpcHistoryError(
					"invalid_cursor",
					"get_messages_page requires a non-empty string nextCursor when hasMore is true",
				);
			}
			if (seenCursors.has(rawData.nextCursor)) {
				throw new RpcHistoryError("duplicate_cursor", `Repeated cursor ${rawData.nextCursor}`);
			}
			if (rawData.messages.length === 0) {
				throw new RpcHistoryError("nonprogress", "get_messages_page returned zero messages while hasMore is true");
			}
			seenCursors.add(rawData.nextCursor);
			nextCursor = rawData.nextCursor;
		} else if (rawData.nextCursor !== undefined && rawData.nextCursor !== null) {
			throw new RpcHistoryError(
				"invalid_cursor",
				"get_messages_page must not provide nextCursor when hasMore is false",
			);
		}

		for (let i = 0; i < rawData.messages.length; i++) {
			messages.push(rawData.messages[i]);
		}

		if (messages.length > pinnedTotal) {
			throw new RpcHistoryError(
				"count_mismatch",
				`Loaded ${messages.length} messages, exceeding totalMessages ${pinnedTotal}`,
			);
		}

		onProgress?.({ loaded: messages.length, total: pinnedTotal });

		if (!hasMore) {
			break;
		}

		cursor = nextCursor;
	}

	if (messages.length !== pinnedTotal) {
		throw new RpcHistoryError(
			"count_mismatch",
			`Final message count ${messages.length} does not match totalMessages ${pinnedTotal}`,
		);
	}

	return messages;
}
