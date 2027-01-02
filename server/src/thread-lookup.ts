import type { CAPABILITIES } from "./local-protocol.js";
import { LocalClient } from "./local-client.js";
import type { DialogueMessage, DialoguePage } from "./catalog-storage.js";
import { memberOf, otherHosts, requireNetwork } from "./network.js";
import { object } from "./pi-records.js";
import { validProjectId } from "./project-definition.js";
import { CommandError } from "./thread-commands.js";

export const FOUND_THREADS = 20;
const CONNECT_MS = 5000;
const ANSWER_MS = 30_000;

/** `matches` counts the messages that match; `messages` are excerpts of the latest ones. */
export type FoundThread = { threadId: string; name?: string; projectId?: string; role?: "coordinator"; archived?: true; lastActivityAt: string;
  named?: true; matches?: number; messages?: DialogueMessage[] };
export type FoundThreads = { threads: FoundThread[]; more?: true; unreadable?: number };
export type ThreadDialogue = Omit<FoundThread, "named" | "matches" | "messages"> & DialoguePage;
export type ThreadQuery = { query?: string; projectId?: string };
/** `refused`: the host answered, and its error says why it cannot do this. */
export type HostAnswer<T> = { host: string; result: T } | { host: string; error: string; refused?: true };

export function threadQuery({ query, projectId }: Record<string, unknown>): ThreadQuery {
  if (query !== undefined && (typeof query !== "string" || !query.trim() || query.length > 256)) throw new CommandError("invalid_command", "Search for 1 to 256 characters");
  if (projectId !== undefined && !validProjectId(projectId)) throw new CommandError("invalid_command", "Invalid project ID");
  return { ...(query === undefined ? {} : { query: query.trim() }), ...(projectId === undefined ? {} : { projectId }) };
}

/** The thread itself: its ID, or a branch it published, which ends in the last characters of that ID. */
export function namesThread(query: string, threadId: string): boolean {
  const end = /(?:^|-)([0-9a-f]{8})$/.exec(query)?.[1];
  return query === threadId || !!end && threadId.endsWith(end);
}

export const words = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

export function localAlias(root: string): string {
  const { hostId, registry } = requireNetwork(root);
  return memberOf(registry, hostId)?.alias ?? "localhost";
}

/** Ask the network's other hosts at once. Each one answers for itself, so an offline host costs only its own threads. */
export function askHosts<T>(root: string, method: (typeof CAPABILITIES)[number], payload: unknown, signal: AbortSignal, only?: string): Promise<HostAnswer<T>[]> {
  const hosts = otherHosts(requireNetwork(root)).filter(({ alias, hostId }) => only === undefined || alias === only || hostId === only);
  return Promise.all(hosts.map(async ({ hostId, alias: host, enabled }): Promise<HostAnswer<T>> => {
    if (!enabled) return { host, error: "disabled in Hosts" };
    const late = new AbortController();
    let timer = setTimeout(() => late.abort(), CONNECT_MS), connected = false;
    try {
      const { client, hello } = await LocalClient.openRemote(root, hostId, undefined, AbortSignal.any([signal, late.signal]));
      connected = true;
      clearTimeout(timer);
      try {
        if (!(hello.capabilities as unknown[]).includes(method)) return { host, error: "needs a newer version of ubipi" };
        timer = setTimeout(() => late.abort(), ANSWER_MS);
        return { host, result: await client.request(method, payload) as T };
      } finally { client.close(); }
    } catch (error) {
      signal.throwIfAborted();
      if (object(error) && error.code === "resource_unavailable") return { host, error: String(error.message), refused: true };
      return { host, error: connected ? `did not answer (${error instanceof Error ? error.message : String(error)})` : "offline" };
    } finally { clearTimeout(timer); }
  }));
}
