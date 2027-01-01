import type { CustomProviderHarness, CustomProviderSummary, UpdateCustomProviderInput } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { type CustomProviderChangeDependencies, createCustomProviderChanges } from "./custom-provider-changes";

function savedProvider(overrides: Partial<CustomProviderSummary> = {}): CustomProviderSummary {
  return {
    id: "local-vllm",
    name: "Local Server",
    baseUrl: "http://127.0.0.1:8080/v1",
    hasApiKey: false,
    headerNames: ["X-Custom"],
    models: [{ id: "model-a", name: "Model A", contextWindow: 128_000, maxOutput: 16_384 }],
    harness: "opencode",
    ...overrides,
  };
}

function harnessFor(initial: CustomProviderSummary) {
  let providers: CustomProviderSummary[] = [initial];
  const calls: Array<{
    providerId: string;
    harness: CustomProviderHarness;
    removed: readonly string[];
    compatibleEdit: boolean | undefined;
  }> = [];
  const reloaded: CustomProviderHarness[] = [];

  const deps: CustomProviderChangeDependencies = {
    service: {
      saveCustomProvider: (_id, _harness, persist) => persist(),
      updateCustomProvider: (providerId, harness, removed, persist, compatibleEdit?: boolean) => {
        calls.push({ providerId, harness, removed, compatibleEdit });
        return persist();
      },
      removeCustomProvider: (_id, persist) => persist(),
      reloadCustomProviderConfig: (harness) => {
        reloaded.push(harness);
        return Effect.succeed("skipped-busy");
      },
      startHarnessForMovedAgents: () => Effect.void,
    },
    customProviders: {
      list: () => providers,
      save: () => Effect.succeed(providers),
      checkUpdate: () => {},
      update: (input) => {
        providers = providers.map((provider) =>
          provider.id === input.id
            ? {
                ...provider,
                name: input.name,
                baseUrl: input.baseUrl,
                models: input.models,
                harness: input.harness ?? provider.harness,
                headerNames: input.headers ? input.headers.map((header) => header.name) : provider.headerNames,
              }
            : provider,
        );
        return Effect.succeed(providers);
      },
      remove: () => Effect.succeed([]),
      listUnreadable: () => [],
      removeUnreadable: () => Effect.succeed([]),
    },
    providerRuntimes: {
      startCustomProviderHarness: () => Effect.void,
    },
  };

  return { changes: createCustomProviderChanges(deps), calls, reloaded };
}

function baseUpdate(overrides: Partial<UpdateCustomProviderInput> = {}): UpdateCustomProviderInput {
  return {
    id: "local-vllm",
    name: "Local Server",
    baseUrl: "http://127.0.0.1:8080/v1",
    models: [{ id: "model-a", name: "Model A", contextWindow: 128_000, maxOutput: 32_768 }],
    headers: [{ name: "X-Custom", value: null }],
    harness: "opencode",
    ...overrides,
  };
}

describe("createCustomProviderChanges.update", () => {
  it("marks maxOutput and additive model edits as compatible while still scheduling reload", async () => {
    const { changes, calls, reloaded } = harnessFor(savedProvider());
    const result = await Effect.runPromise(
      changes.update(
        baseUpdate({
          models: [
            { id: "model-a", name: "Model A", contextWindow: 128_000, maxOutput: 32_768 },
            { id: "model-b", name: "Model B", contextWindow: 64_000, maxOutput: 8_192 },
          ],
        }),
      ),
    );
    expect(result.restart).toBe("skipped-busy");
    expect(reloaded).toEqual(["opencode"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.removed).toEqual([]);
    expect(calls[0]?.compatibleEdit).toBe(true);
  });

  it("marks baseUrl, harness, apiKey, header, and model-removal edits as incompatible", async () => {
    const breakingCases: readonly Partial<UpdateCustomProviderInput>[] = [
      { baseUrl: "http://127.0.0.1:9090/v1" },
      { harness: "pi" },
      { apiKey: "new-secret" },
      { headers: [{ name: "X-Custom", value: "changed" }] },
      { headers: [] },
      { headers: [{ name: "X-Other", value: null }] },
      { models: [{ id: "model-b", name: "Model B" }] },
    ];

    for (const patch of breakingCases) {
      const { changes, calls } = harnessFor(savedProvider());
      await Effect.runPromise(changes.update(baseUpdate(patch)));
      expect(calls[0]?.compatibleEdit).toBe(false);
    }
  });
});
