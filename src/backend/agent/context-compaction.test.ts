import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStore } from "../agent-store";
import { OpenBotDatabase } from "../openbot-database";
import { ContextCompaction } from "./context-compaction";
import type { ProviderPort } from "./provider-runtime";

const EXTERNAL_THREAD_ID = "ext-thread-1";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function createCompaction(): Promise<{
  compaction: ContextCompaction;
  database: OpenBotDatabase;
  agentId: string;
  threadId: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), "openbot-compaction-test-"));
  tempDirs.push(dir);
  const userData = join(dir, "userData");
  const home = join(dir, "home");
  const database = new OpenBotDatabase(userData);
  database.initialize();
  const store = new AgentStore(userData, home, database);
  await Effect.runPromise(store.initialize());
  const agent = await Effect.runPromise(
    store.createAgent({
      name: "Test Agent",
      description: "",
      avatarSeed: "test-seed",
      avatarHue: null,
      provider: "opencode",
      model: "custom/model",
    }),
  );
  const threadId = agent.threadId ?? "thread-1";
  const now = new Date().toISOString();
  database.connection
    .prepare(
      `INSERT INTO projection_threads (thread_id, agent_id, title, created_at, updated_at, last_event_sequence)
       VALUES (?, ?, 'Chat', ?, ?, 1)
       ON CONFLICT(thread_id) DO NOTHING`,
    )
    .run(threadId, agent.id, now, now);
  database.connection
    .prepare(
      `INSERT INTO projection_provider_sessions
         (id, thread_id, provider, external_session_id, model, effort, state, created_at, updated_at, last_event_sequence)
       VALUES ('sess-1', ?, ?, ?, 'custom/model', 'high', 'active', ?, ?, 1)`,
    )
    .run(threadId, agent.provider, EXTERNAL_THREAD_ID, now, now);

  const providers: ProviderPort = {
    isReady: () => true,
    isBlocked: () => false,
    clientForAgent: () => null,
    lastCompactionMode: () => "events",
  };

  const compaction = new ContextCompaction({
    store,
    providers,
    emitError: () => {},
    scheduleDrain: () => {},
    rotateSession: () => Effect.succeed(null),
    loadSession: () => Effect.succeed(false),
    rotatesSession: () => false,
    threadAgent: (saved) => saved,
    adoptPreparedSession: () => Effect.succeed(null),
    runningCompactionMode: () => "events",
    isStopping: () => false,
    changed: () => {},
    compacted: () => {},
    reported: () => {},
    saveUsage: () => {},
    compactBeforeCacheExpiry: () => {},
  });

  return { compaction, database, agentId: agent.id, threadId };
}

describe("ContextCompaction.observeCompaction", () => {
  it("clears stale pre-compaction usage when compaction completes without a smaller usage report", async () => {
    const { compaction, database, agentId, threadId } = await createCompaction();
    try {
      compaction.observeUsage(EXTERNAL_THREAD_ID, 200_300, 1_000_000, true, null);
      compaction.observeCompaction(EXTERNAL_THREAD_ID, "running");
      compaction.observeCompaction(EXTERNAL_THREAD_ID, "completed");

      const [snapshot] = compaction.threadSnapshot([{ id: agentId, threadId }]);
      expect(snapshot?.usage).toBeNull();
      expect(compaction.contextUsage(EXTERNAL_THREAD_ID)).toBeNull();
      expect(snapshot?.compaction?.status).toBe("completed");
      expect(snapshot?.compaction?.beforeTokens).toBe(200_300);

      compaction.observeUsage(EXTERNAL_THREAD_ID, 12_400, 1_000_000, true, null);
      const [after] = compaction.threadSnapshot([{ id: agentId, threadId }]);
      expect(after?.usage?.usedTokens).toBe(12_400);
      expect(after?.compaction?.afterTokens).toBe(12_400);
    } finally {
      compaction.dispose();
      database.close();
    }
  });

  it("keeps updated usage when a smaller post-compaction usage already arrived", async () => {
    const { compaction, database, agentId, threadId } = await createCompaction();
    try {
      compaction.observeUsage(EXTERNAL_THREAD_ID, 200_300, 1_000_000, true, null);
      compaction.observeCompaction(EXTERNAL_THREAD_ID, "running");
      compaction.observeUsage(EXTERNAL_THREAD_ID, 30_000, 1_000_000, true, null);
      compaction.observeCompaction(EXTERNAL_THREAD_ID, "completed");

      const [snapshot] = compaction.threadSnapshot([{ id: agentId, threadId }]);
      expect(snapshot?.usage?.usedTokens).toBe(30_000);
      expect(snapshot?.compaction?.beforeTokens).toBe(200_300);
    } finally {
      compaction.dispose();
      database.close();
    }
  });

  it("keeps usage when compaction fails or reports unchanged context", async () => {
    const failed = await createCompaction();
    try {
      failed.compaction.observeUsage(EXTERNAL_THREAD_ID, 200_300, 1_000_000, true, null);
      failed.compaction.observeCompaction(EXTERNAL_THREAD_ID, "running");
      failed.compaction.observeCompaction(EXTERNAL_THREAD_ID, "failed");
      expect(
        failed.compaction.threadSnapshot([{ id: failed.agentId, threadId: failed.threadId }])[0]?.usage?.usedTokens,
      ).toBe(200_300);
    } finally {
      failed.compaction.dispose();
      failed.database.close();
    }

    const noop = await createCompaction();
    try {
      noop.compaction.observeUsage(EXTERNAL_THREAD_ID, 200_300, 1_000_000, true, null);
      noop.compaction.observeCompaction(EXTERNAL_THREAD_ID, "running");
      noop.compaction.observeCompaction(EXTERNAL_THREAD_ID, "completed", "unchanged");
      expect(
        noop.compaction.threadSnapshot([{ id: noop.agentId, threadId: noop.threadId }])[0]?.usage?.usedTokens,
      ).toBe(200_300);
    } finally {
      noop.compaction.dispose();
      noop.database.close();
    }
  });
});
