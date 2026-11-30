import {
  ATTACHMENT_MAX_AGE_MS,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_SESSION_BUDGET_BYTES,
  STORAGE_KEYS,
  type AttachmentRef,
} from './protocol';
import type { AttachmentReadChunkResponse } from './messages';
import { base64ToBytes, bytesToBase64 } from './base64-chunk';

const ATTACHMENT_DB_NAME = 'ask-em-attachments';
const ATTACHMENT_DB_VERSION = 1;
const ATTACHMENT_OBJECT_STORE = 'attachments';

export type AttachmentStatus = 'writing' | 'ready';

export type AttachmentMetadata = {
  ref: AttachmentRef;
  submitId: string;
  ownerTabId: number;
  ownerWorkspaceId?: string;
  createdAt: number;
  status: AttachmentStatus;
  bytesWritten: number;
};

export type AttachmentMetadataState = Record<string, AttachmentMetadata>;

type CreateAttachmentInput = {
  submitId: string;
  ref: AttachmentRef;
  ownerTabId: number | undefined;
  now?: number;
};

type AppendChunkInput = {
  submitId: string;
  attachmentId: string;
  offset: number;
  chunkBase64: string;
};

type FinalizeAttachmentInput = {
  submitId: string;
  attachmentId: string;
};

type ReadChunkInput = {
  attachmentId: string;
  offset: number;
  maxBytes: number;
};

let attachmentDbPromise: Promise<IDBDatabase> | null = null;

function createQueue() {
  let tail = Promise.resolve();

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task, task);
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

const attachmentQueue = createQueue();

// In-flight chunk bytes for attachments still in `writing` status. Accumulating
// the chunks in memory and writing the assembled Blob to IndexedDB exactly once
// at finalize keeps the at-rest write cost O(file size) instead of O(file size^2)
// — the previous read-prior-Blob + re-put-whole-Blob per chunk wrote ~1.25GB for
// a single 25MB file. A service-worker restart mid-upload abandons these parts by
// design (we never resume an in-flight delivery); finalize validates the assembled
// size so a restart-truncated upload fails closed instead of finalizing short.
const pendingBlobParts = new Map<string, ArrayBuffer[]>();

function purgePendingBlobParts(attachmentIds: string[]): void {
  for (const attachmentId of attachmentIds) {
    pendingBlobParts.delete(attachmentId);
  }
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function waitForTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function openAttachmentDb(): Promise<IDBDatabase> {
  if (!attachmentDbPromise) {
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(ATTACHMENT_DB_NAME, ATTACHMENT_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ATTACHMENT_OBJECT_STORE)) {
          db.createObjectStore(ATTACHMENT_OBJECT_STORE);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          if (attachmentDbPromise === opening) {
            attachmentDbPromise = null;
          }
        };
        db.onversionchange = () => {
          db.close();
          if (attachmentDbPromise === opening) {
            attachmentDbPromise = null;
          }
        };
        resolve(db);
      };
      request.onerror = () => {
        if (attachmentDbPromise === opening) {
          attachmentDbPromise = null;
        }
        reject(request.error ?? new Error('Failed to open attachment store'));
      };
    });

    attachmentDbPromise = opening;
  }

  return attachmentDbPromise;
}

async function withAttachmentObjectStore<T>(
  mode: IDBTransactionMode,
  run: (objectStore: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openAttachmentDb();
  const transaction = db.transaction(ATTACHMENT_OBJECT_STORE, mode);
  const done = waitForTransaction(transaction);
  const objectStore = transaction.objectStore(ATTACHMENT_OBJECT_STORE);
  const result = await run(objectStore);
  await done;
  return result;
}

async function getBlob(attachmentId: string): Promise<Blob | null> {
  return withAttachmentObjectStore('readonly', async (objectStore) => {
    const result = await requestToPromise<Blob | undefined>(objectStore.get(attachmentId));
    return result ?? null;
  });
}

async function putBlob(attachmentId: string, blob: Blob): Promise<void> {
  await withAttachmentObjectStore('readwrite', async (objectStore) => {
    await requestToPromise(objectStore.put(blob, attachmentId));
  });
}

async function deleteBlobs(attachmentIds: string[]): Promise<void> {
  if (attachmentIds.length === 0) {
    return;
  }

  await withAttachmentObjectStore('readwrite', async (objectStore) => {
    await Promise.all(attachmentIds.map((attachmentId) => requestToPromise(objectStore.delete(attachmentId))));
  });
}

async function clearBlobs(): Promise<void> {
  await withAttachmentObjectStore('readwrite', async (objectStore) => {
    await requestToPromise(objectStore.clear());
  });
}

async function listBlobIds(): Promise<string[]> {
  return withAttachmentObjectStore('readonly', async (objectStore) => {
    const keys = await requestToPromise<IDBValidKey[]>(objectStore.getAllKeys());
    return keys.filter((key): key is string => typeof key === 'string');
  });
}

async function readMetadataState(): Promise<AttachmentMetadataState> {
  const result = await chrome.storage.session.get(STORAGE_KEYS.attachments);
  return (result[STORAGE_KEYS.attachments] as AttachmentMetadataState | undefined) ?? {};
}

async function writeMetadataState(state: AttachmentMetadataState): Promise<void> {
  if (Object.keys(state).length === 0) {
    await chrome.storage.session.remove(STORAGE_KEYS.attachments);
    return;
  }

  await chrome.storage.session.set({ [STORAGE_KEYS.attachments]: state });
}

function getReservedBytes(state: AttachmentMetadataState): number {
  return Object.values(state).reduce((total, metadata) => total + metadata.ref.size, 0);
}

function getSubmitAttachmentCount(state: AttachmentMetadataState, submitId: string): number {
  return Object.values(state).filter((metadata) => metadata.submitId === submitId).length;
}

function validateAttachmentRef(ref: AttachmentRef) {
  if (!ref.id || !ref.name || !ref.mime) {
    throw new Error('Invalid attachment metadata');
  }

  if (!Number.isFinite(ref.size) || ref.size < 0) {
    throw new Error('Invalid attachment size');
  }

  if (ref.size > ATTACHMENT_MAX_FILE_BYTES) {
    throw new Error('attachment too large');
  }
}

async function sweepExpiredFromState(
  state: AttachmentMetadataState,
  now = Date.now(),
): Promise<AttachmentMetadataState> {
  const expiredIds = Object.entries(state)
    .filter(([, metadata]) => now - metadata.createdAt >= ATTACHMENT_MAX_AGE_MS)
    .map(([attachmentId]) => attachmentId);

  if (expiredIds.length === 0) {
    return state;
  }

  const nextState = { ...state };
  for (const attachmentId of expiredIds) {
    delete nextState[attachmentId];
  }

  purgePendingBlobParts(expiredIds);
  await deleteBlobs(expiredIds);
  return nextState;
}

async function deleteMetadataEntries(
  state: AttachmentMetadataState,
  attachmentIds: string[],
): Promise<AttachmentMetadataState> {
  if (attachmentIds.length === 0) {
    return state;
  }

  const nextState = { ...state };
  for (const attachmentId of attachmentIds) {
    delete nextState[attachmentId];
  }

  purgePendingBlobParts(attachmentIds);
  await deleteBlobs(attachmentIds);
  return nextState;
}

export async function createAttachment(input: CreateAttachmentInput): Promise<AttachmentRef> {
  return attachmentQueue.run(async () => {
    if (typeof input.ownerTabId !== 'number') {
      throw new Error('Attachment owner tab is required');
    }

    validateAttachmentRef(input.ref);

    const now = input.now ?? Date.now();
    const currentState = await readMetadataState();
    const sweptState = await sweepExpiredFromState(currentState, now);

    if (sweptState[input.ref.id]) {
      throw new Error('Attachment already exists');
    }

    if (getSubmitAttachmentCount(sweptState, input.submitId) >= ATTACHMENT_MAX_COUNT) {
      throw new Error('too many files');
    }

    if (getReservedBytes(sweptState) + input.ref.size > ATTACHMENT_SESSION_BUDGET_BYTES) {
      throw new Error('attachment budget exceeded');
    }

    const nextState: AttachmentMetadataState = {
      ...sweptState,
      [input.ref.id]: {
        ref: input.ref,
        submitId: input.submitId,
        ownerTabId: input.ownerTabId,
        createdAt: now,
        status: 'writing',
        bytesWritten: 0,
      },
    };

    await writeMetadataState(nextState);
    return input.ref;
  });
}

export async function appendAttachmentChunk(input: AppendChunkInput): Promise<AttachmentMetadata> {
  return attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const metadata = state[input.attachmentId];

    if (!metadata || metadata.submitId !== input.submitId) {
      throw new Error('Attachment not found');
    }

    if (metadata.status !== 'writing') {
      throw new Error('Attachment is not writable');
    }

    if (input.offset !== metadata.bytesWritten) {
      throw new Error('Attachment chunk offset mismatch');
    }

    const bytes = base64ToBytes(input.chunkBase64);
    const nextBytesWritten = metadata.bytesWritten + bytes.byteLength;

    if (nextBytesWritten > metadata.ref.size) {
      throw new Error('Attachment chunk exceeds declared size');
    }

    const nextMetadata: AttachmentMetadata = {
      ...metadata,
      bytesWritten: nextBytesWritten,
    };

    await writeMetadataState({
      ...state,
      [input.attachmentId]: nextMetadata,
    });

    // Only append to in-memory chunk parts after metadata persistence succeeds,
    // so a failed storage write never leaves pendingBlobParts out of sync.
    // base64ToBytes returns a fresh, full-length Uint8Array, so its backing buffer
    // is exactly this chunk — reference it directly (zero-copy) as a Blob part.
    const parts = pendingBlobParts.get(input.attachmentId) ?? [];
    parts.push(bytes.buffer as ArrayBuffer);
    pendingBlobParts.set(input.attachmentId, parts);

    return nextMetadata;
  });
}

export async function finalizeAttachment(input: FinalizeAttachmentInput): Promise<AttachmentRef> {
  return attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const metadata = state[input.attachmentId];

    if (!metadata || metadata.submitId !== input.submitId) {
      throw new Error('Attachment not found');
    }

    if (metadata.bytesWritten !== metadata.ref.size) {
      throw new Error('Attachment is incomplete');
    }

    const parts = pendingBlobParts.get(input.attachmentId) ?? [];
    const blob = new Blob(parts, { type: metadata.ref.mime });

    // Guards a service-worker restart mid-upload: the persisted bytesWritten can
    // still claim the full size while the in-memory parts only hold the chunks
    // appended after the restart. Assemble-and-verify fails closed and cleans up
    // the broken entry immediately instead of leaving budget reserved until TTL.
    if (blob.size !== metadata.ref.size) {
      const nextState = await deleteMetadataEntries(state, [input.attachmentId]);
      await writeMetadataState(nextState);
      throw new Error('Attachment is incomplete');
    }

    await putBlob(input.attachmentId, blob);
    pendingBlobParts.delete(input.attachmentId);

    const nextMetadata: AttachmentMetadata = {
      ...metadata,
      status: 'ready',
    };

    await writeMetadataState({
      ...state,
      [input.attachmentId]: nextMetadata,
    });

    return metadata.ref;
  });
}

export async function bindAttachments(submitId: string, workspaceId: string): Promise<void> {
  await attachmentQueue.run(async () => {
    const state = await readMetadataState();
    let changed = false;
    const nextState: AttachmentMetadataState = {};

    for (const [attachmentId, metadata] of Object.entries(state)) {
      if (metadata.submitId !== submitId) {
        nextState[attachmentId] = metadata;
        continue;
      }

      changed = true;
      nextState[attachmentId] = {
        ...metadata,
        ownerWorkspaceId: workspaceId,
      };
    }

    if (changed) {
      await writeMetadataState(nextState);
    }
  });
}

export async function readAttachmentChunk(input: ReadChunkInput): Promise<AttachmentReadChunkResponse> {
  return attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const metadata = state[input.attachmentId];

    if (!metadata) {
      throw new Error('Attachment not found');
    }

    if (metadata.status !== 'ready') {
      throw new Error('Attachment is not ready');
    }

    if (input.offset < 0 || input.maxBytes <= 0) {
      throw new Error('Invalid attachment read range');
    }

    const blob = await getBlob(input.attachmentId);
    if (!blob) {
      throw new Error('Attachment bytes not found');
    }

    const start = Math.min(input.offset, blob.size);
    const end = Math.min(start + input.maxBytes, blob.size);
    const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());

    return {
      attachmentId: input.attachmentId,
      offset: start,
      nextOffset: end,
      chunkBase64: bytesToBase64(bytes),
      done: end >= blob.size,
    };
  });
}

export async function releaseSubmitAttachments(submitId: string): Promise<void> {
  await attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const attachmentIds = Object.entries(state)
      .filter(([, metadata]) => metadata.submitId === submitId)
      .map(([attachmentId]) => attachmentId);
    const nextState = await deleteMetadataEntries(state, attachmentIds);
    await writeMetadataState(nextState);
  });
}

export async function abortAttachments(input: { submitId: string } | { ids: string[] }): Promise<void> {
  await attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const attachmentIds = 'submitId' in input
      ? Object.entries(state)
        .filter(([, metadata]) => metadata.submitId === input.submitId)
        .map(([attachmentId]) => attachmentId)
      : input.ids;
    const nextState = await deleteMetadataEntries(state, attachmentIds);
    await writeMetadataState(nextState);
  });
}

export async function sweepExpiredAttachments(now = Date.now()): Promise<number> {
  return attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const nextState = await sweepExpiredFromState(state, now);
    await writeMetadataState(nextState);
    return Object.keys(state).length - Object.keys(nextState).length;
  });
}

export async function sweepOrphanAttachmentBlobs(): Promise<number> {
  return attachmentQueue.run(async () => {
    const [state, blobIds] = await Promise.all([readMetadataState(), listBlobIds()]);
    const orphanIds = blobIds.filter((blobId) => !state[blobId]);
    await deleteBlobs(orphanIds);
    return orphanIds.length;
  });
}

export async function startupSweepAttachments(now = Date.now()): Promise<{ expired: number; orphaned: number }> {
  return attachmentQueue.run(async () => {
    const initialState = await readMetadataState();
    const afterExpiredState = await sweepExpiredFromState(initialState, now);
    const expired = Object.keys(initialState).length - Object.keys(afterExpiredState).length;

    // Any attachment left in `writing` without in-memory chunks was abandoned
    // across a service-worker restart and can never be finalized cleanly.
    const abandonedWritingIds = Object.entries(afterExpiredState)
      .filter(
        ([attachmentId, metadata]) =>
          metadata.status === 'writing' && !pendingBlobParts.has(attachmentId),
      )
      .map(([attachmentId]) => attachmentId);

    const nextState = await deleteMetadataEntries(afterExpiredState, abandonedWritingIds);

    if (expired > 0 || abandonedWritingIds.length > 0) {
      await writeMetadataState(nextState);
    }

    const blobIds = await listBlobIds();
    const orphanBlobIds = blobIds.filter((blobId) => !nextState[blobId]);
    await deleteBlobs(orphanBlobIds);

    return {
      expired,
      orphaned: abandonedWritingIds.length + orphanBlobIds.length,
    };
  });
}

export async function sweepAttachmentsByOwnerTab(tabId: number): Promise<number> {
  return attachmentQueue.run(async () => {
    const state = await readMetadataState();
    const attachmentIds = Object.entries(state)
      .filter(([, metadata]) => metadata.ownerTabId === tabId && !metadata.ownerWorkspaceId)
      .map(([attachmentId]) => attachmentId);
    const nextState = await deleteMetadataEntries(state, attachmentIds);
    await writeMetadataState(nextState);
    return attachmentIds.length;
  });
}

export async function clearAllAttachments(): Promise<void> {
  await attachmentQueue.run(async () => {
    pendingBlobParts.clear();
    await Promise.all([
      chrome.storage.session.remove(STORAGE_KEYS.attachments),
      clearBlobs(),
    ]);
  });
}

export async function getReservedAttachmentBytes(): Promise<number> {
  return attachmentQueue.run(async () => getReservedBytes(await readMetadataState()));
}

export async function getAttachmentMetadata(attachmentId: string): Promise<AttachmentMetadata | null> {
  return attachmentQueue.run(async () => {
    const state = await readMetadataState();
    return state[attachmentId] ?? null;
  });
}
