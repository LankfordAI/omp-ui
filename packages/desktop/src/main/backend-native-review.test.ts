import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CH } from '@omp-ui/core';
import { NATIVE_SHARE_DEFAULT_TTL_MS, REVIEW_PROSE, type NativeShareGuestAuth } from '@omp-ui/core/native-share';
import { reviewBody, reviewHash, type ReviewRange } from '@omp-ui/core/native-share-review';
import { splitAnnotationContext } from '@omp-ui/core/annotations';
import type { RemoteState } from '@omp-ui/core/types';
import { MainBackend } from './backend';
import { NativeShareManager } from './native-share-manager';

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '0.0.0', getPath: () => os.tmpdir() },
  dialog: {}, ipcMain: {}, safeStorage: { isEncryptionAvailable: () => false },
}));

const tab = 'shared';
let backend: MainBackend;
let root: string;
afterEach(async () => {
  await backend?.killAll();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

async function setup() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-dispatch-'));
  vi.stubEnv('PI_CODING_AGENT_DIR', path.join(root, 'agent'));
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, isCrashed: () => false, send: vi.fn() } };
  backend = new MainBackend(win as never, path.join(root, 'registry.json'), { appVersion: '1' });
  const binding = { runtimeKey: 'runtime', sessionId: randomUUID(), root };
  let changed = false;
  const manager = new NativeShareManager({
    enabled: () => true, remoteState: () => ({ status: 'listening', urls: ['http://localhost/'] } as RemoteState),
    resolveShareOrigin: () => 'http://localhost', hostLabel: () => 'private', sessionTitle: () => 'Review',
    sessionEligibility: () => ({ live: true, owned: true, local: true, private: false, chat: false, mode: 'rpc' }),
    sessionStatus: () => 'live-eligible', pinWriteApproval: async () => {}, needsWriteApprovalPin: () => false,
    disconnectGuest: vi.fn(), disconnectAllGuests: vi.fn(), refreshGuestRole: vi.fn(), publishState: vi.fn(), publishPresence: vi.fn(),
    reviewBindingCurrent: () => true, onReviewChanged: vi.fn(),
    resolveReviewSources: async (_tab, ranges) => ({ binding, results: ranges.map(() => ({
      path: 'index.ts', quote: changed ? null : '+hello', status: changed ? 'outdated' as const : 'current' as const,
    })) }),
  });
  const be = backend as unknown as {
    nativeShare: NativeShareManager;
    sessions: { clientRpcSend: (tab: string, frame: Record<string, unknown>) => boolean; isTurnRunning: () => boolean };
    remote: { sendToGuest: (...args: unknown[]) => void };
    remoteInstances: { ownerOf: (id: string) => string | null; tryNotify: (...args: unknown[]) => boolean };
    handleClientRpcSend(tab: string, frame: Record<string, unknown>, auth: NativeShareGuestAuth | null): Promise<void>;
  };
  be.nativeShare = manager;
  const send = vi.spyOn(be.sessions, 'clientRpcSend').mockReturnValue(true);
  vi.spyOn(be.sessions, 'isTurnRunning').mockReturnValue(true);
  const error = vi.spyOn(be.remote, 'sendToGuest').mockImplementation(() => {});
  const link = await manager.createShare(tab, 'participant', NATIVE_SHARE_DEFAULT_TTL_MS, { maxUses: null });
  const redeemed = manager.redeem({ shareId: link.link.shareId, secret: link.url.split('#')[1]!, displayName: 'Ada', role: 'participant' });
  if (!('token' in redeemed)) throw new Error('Invite failed');
  const auth = redeemed.auth;
  const { epoch } = (await manager.getReview(null, tab))!;
  const range: ReviewRange = { source: { kind: 'branch', path: 'index.ts' }, revision: reviewHash('revision'), side: 'new', firstRow: 0, lastRow: 0, startLine: 7, endLine: 7, quoteHash: reviewHash('+hello') };
  const post = await manager.editReview(null, tab, { epoch, opId: randomUUID(), kind: 'post', range, text: 'private to discussion' });
  const reply = await manager.editReview(auth, tab, { epoch, opId: randomUUID(), kind: 'reply', threadId: post.threadId, text: 'fix @index.ts ultrathink' });
  const snapshot = (await manager.getReview(auth, tab))!;
  const messageIds = [reply.messageId!];
  const body = reviewBody(snapshot, messageIds);
  const frame = { type: 'prompt', id: 'review', message: REVIEW_PROSE, reviewSelection: { epoch, messageIds, previewHash: reviewHash(body) } };
  const pending = manager.appendChatMessage(tab, { kind: 'guest', id: auth.guestId, name: 'Ada' }, 'pending chat');
  expect(send).not.toHaveBeenCalled();
  return { send, error, manager, auth, frame, binding, body, pending, be, change: () => { changed = true; } };
}

it('admits just one attributed reply without consuming People chat, even while busy', async () => {
  const { be, frame, auth, send, body, binding, manager, pending } = await setup();
  await be.handleClientRpcSend(tab, frame, auth);
  expect(send).toHaveBeenCalledExactlyOnceWith(tab, { type: 'prompt', id: 'review', message: `[From Ada]\n${body}`, streamingBehavior: 'followUp', reviewGuard: { binding, requireApproval: true } });
  expect(body).not.toMatch(/private to discussion|pending chat|@index/);
  expect(body).toContain('ultrathink');
  expect(splitAnnotationContext(body).annotations).toHaveLength(1);
  expect(manager.peekUnreadChatDigest(tab)?.messageIds).toEqual([pending.id]);
});

it('refuses a changed preview, attachments and demoted senders with correlated failures', async () => {
  const { be, frame, auth, send, change, manager, error } = await setup();
  await be.handleClientRpcSend(tab, { ...frame, images: [] }, auth);
  change();
  await be.handleClientRpcSend(tab, frame, auth);
  await manager.setGuestRole(auth.guestId, 'viewer');
  await be.handleClientRpcSend(tab, frame, auth);
  expect(send).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledTimes(3);
  for (const args of error.mock.calls) expect(args).toEqual([auth.guestId, CH.onRpcFrame, [tab, expect.objectContaining({ id: 'review', success: false })]]);
});

it('forwards a guarded host body to a joined owner, not a selector or chat digest', async () => {
  const { be, frame, send, body, binding } = await setup();
  vi.spyOn(be.remoteInstances, 'ownerOf').mockReturnValue('joined');
  const forward = vi.spyOn(be.remoteInstances, 'tryNotify').mockReturnValue(true);
  await be.handleClientRpcSend(tab, frame, null);
  expect(forward).toHaveBeenCalledExactlyOnceWith('joined', CH.rpcSend, [tab, { type: 'prompt', id: 'review', message: body, streamingBehavior: 'followUp', reviewGuard: { binding, requireApproval: false } }]);
  expect(send).not.toHaveBeenCalled();
});
