import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { applyRelayCommand } from "./commands.ts";
import { RELAY_DOMAIN, RELAY_SCHEMA } from "./model.ts";
import type { RelayState } from "./model.ts";

/**
 * Append-only-ish workbench store for the relay context. Commands are applied
 * to a cloned state; the clone is atomically persisted (temp file + rename)
 * before it becomes the live state. Version conflicts (baseVersion mismatch)
 * are rejected inside the command dispatcher with HTTP 409.
 */
export class RelayJournal {
  private state: RelayState;
  private path?: string;

  constructor(seed: RelayState, path?: string) {
    this.path = path;
    this.state = structuredClone(seed);
    if (path) {
      try {
        const saved = JSON.parse(readFileSync(path, "utf8")) as RelayState;
        if (saved.schema !== RELAY_SCHEMA || saved.domain !== RELAY_DOMAIN
          || !Number.isSafeInteger(saved.version) || !saved.meet
          || !saved.runners || !Array.isArray(saved.teams) || !Array.isArray(saved.legs)
          || !Array.isArray(saved.supplements) || !Array.isArray(saved.reviews)
          || !Array.isArray(saved.editions) || !Array.isArray(saved.events)) {
          throw new Error("Unsupported or damaged relay journal");
        }
        this.state = saved;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  read(): RelayState {
    return structuredClone(this.state);
  }

  submit(input: Record<string, unknown>) {
    const next = this.read();
    const result = applyRelayCommand(next, input);
    return this.persist(next, result);
  }

  private persist<T>(next: RelayState, result: T) {
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true });
      const temp = this.path + ".next";
      writeFileSync(temp, JSON.stringify(next));
      renameSync(temp, this.path);
    }
    this.state = next;
    return { version: next.version, result };
  }
}
