import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { normalizePlayerRef } from "./normalize.js";

/**
 * The two roster divisions the Parity API reports. The targeting report
 * treats `open` and `women` as its comparison buckets; unresolved players
 * are absent, never guessed.
 */
export type PlayerDivision = "open" | "women";

/** Whether a human has confirmed an identity and division, or it is a best guess. */
export type IdentityStatus = "confirmed" | "tentative";

/** One canonical identity as the overlay reports it. */
export type PlayerIdentity = {
  canonical: string;
  division: PlayerDivision;
  status: IdentityStatus;
};

/** Every overlay key mapped to the identity it belongs to. */
export type PlayerIdentityMap = ReadonlyMap<string, PlayerIdentity>;

const identityEntry = z.object({
  canonical: z.string().min(1),
  aliases: z.array(z.string()).optional().default([]),
  division: z.enum(["open", "women"]),
  status: z.enum(["confirmed", "tentative"]),
});

const identityFile = z.object({
  version: z.literal(1),
  identities: z.array(identityEntry),
});

/** The overlay key rule: the same normalized lower-case name the store and API use. */
function identityKey(raw: string): string {
  return normalizePlayerRef(raw).name.toLowerCase();
}

/**
 * Parse and index a shared player identity overlay. Every canonical name
 * and every alias resolves to the same canonical identity, so callers never
 * repeat the alias merges. Duplicate keys are an error: two identities
 * claiming the same spelling would make every downstream merge ambiguous.
 */
export function parsePlayerIdentities(raw: unknown): PlayerIdentityMap {
  const file = identityFile.parse(raw);
  const identities = new Map<string, PlayerIdentity>();
  const add = (key: string, identity: PlayerIdentity): void => {
    if (identities.has(key)) {
      throw new Error(`duplicate player identity key: ${key}`);
    }
    identities.set(key, identity);
  };
  for (const entry of file.identities) {
    const identity: PlayerIdentity = {
      canonical: identityKey(entry.canonical),
      division: entry.division,
      status: entry.status,
    };
    add(identity.canonical, identity);
    for (const alias of entry.aliases) {
      add(identityKey(alias), identity);
    }
  }
  return identities;
}

/** The project root that owns this module's source or build tree. */
function projectRoot(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** The default overlay path beside the parity-mcp project. */
export function defaultPlayerIdentitiesPath(): string {
  const dataDir = process.env.PARITY_DATA_DIR ?? resolve(projectRoot(), "../../../parity-data");
  return resolve(dataDir, "player-identities.json");
}

/** Load and parse the overlay at `path`, defaulting to the shared data tree. */
export function loadPlayerIdentities(path: string = defaultPlayerIdentitiesPath()): PlayerIdentityMap {
  return parsePlayerIdentities(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * The team overlay: the same idea as the player overlay, for team names. A
 * team's captain is the identity a season is built around, but a team can
 * change captain mid-season, which no mechanical rule can see. Confirmed
 * merges live here, scoped to one league.
 */
export type TeamIdentityMap = ReadonlyMap<string, string>;

const teamEntry = z.object({
  league: z.number().int().min(1),
  canonical: z.string().min(1),
  aliases: z.array(z.string()).optional().default([]),
});

const teamFile = z.object({
  version: z.literal(1),
  teams: z.array(teamEntry),
});

/** One overlay key: the league and the exact stored team name. */
export function teamIdentityKey(league: number, name: string): string {
  return `${league}:${name}`;
}

/** Parse and index the shared team identity overlay. */
export function parseTeamIdentities(raw: unknown): TeamIdentityMap {
  const file = teamFile.parse(raw);
  const teams = new Map<string, string>();
  const add = (key: string, canonical: string): void => {
    if (teams.has(key)) {
      throw new Error(`duplicate team identity key: ${key}`);
    }
    teams.set(key, canonical);
  };
  for (const entry of file.teams) {
    add(teamIdentityKey(entry.league, entry.canonical), entry.canonical);
    for (const alias of entry.aliases) {
      add(teamIdentityKey(entry.league, alias), entry.canonical);
    }
  }
  return teams;
}

/** The default team overlay path beside the parity-mcp project. */
export function defaultTeamIdentitiesPath(): string {
  const dataDir = process.env.PARITY_DATA_DIR ?? resolve(projectRoot(), "../../../parity-data");
  return resolve(dataDir, "team-identities.json");
}

/** Load and parse the team overlay, defaulting to the shared data tree. */
export function loadTeamIdentities(path: string = defaultTeamIdentitiesPath()): TeamIdentityMap {
  return parseTeamIdentities(JSON.parse(readFileSync(path, "utf8")));
}
