import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultPlayerIdentitiesPath,
  defaultTeamIdentitiesPath,
  loadPlayerIdentities,
  loadTeamIdentities,
  parsePlayerIdentities,
  parseTeamIdentities,
} from "../src/data/identity.js";

const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const VALID = {
  version: 1,
  identities: [
    {
      canonical: " Annie Christie ",
      aliases: ["Annie (S)"],
      division: "women",
      status: "confirmed",
    },
  ],
};

describe("parsePlayerIdentities", () => {
  it("normalizes canonical and alias keys to one identity", () => {
    const identities = parsePlayerIdentities(VALID);
    expect(identities.get("annie christie")).toEqual({
      canonical: "annie christie",
      division: "women",
      status: "confirmed",
    });
    expect(identities.get("annie")).toEqual({
      canonical: "annie christie",
      division: "women",
      status: "confirmed",
    });
  });

  it("records the canonical identity beside its division and status", () => {
    const identities = parsePlayerIdentities({
      version: 1,
      identities: [
        {
          canonical: "Kashi Lee",
          aliases: ["Kashi", "Kashie Lee", "Sashi"],
          division: "women",
          status: "tentative",
        },
      ],
    });
    for (const key of ["kashi lee", "kashi", "kashie lee", "sashi"]) {
      expect(identities.get(key)).toEqual({
        canonical: "kashi lee",
        division: "women",
        status: "tentative",
      });
    }
  });

  it("rejects an unknown division", () => {
    expect(() =>
      parsePlayerIdentities({
        version: 1,
        identities: [{ canonical: "Someone", division: "male", status: "confirmed" }],
      }),
    ).toThrow(/division/);
  });

  it("rejects a bad version", () => {
    expect(() => parsePlayerIdentities({ version: 2, identities: [] })).toThrow(/version/);
  });

  it("rejects duplicate keys across entries", () => {
    expect(() =>
      parsePlayerIdentities({
        version: 1,
        identities: [
          { canonical: "One", division: "open", status: "confirmed" },
          { canonical: "Two", aliases: ["One"], division: "women", status: "confirmed" },
        ],
      }),
    ).toThrow(/duplicate/i);
  });

  it("rejects identities that are not an array", () => {
    expect(() => parsePlayerIdentities({ version: 1, identities: {} })).toThrow(/identities/);
  });
});

describe("loadPlayerIdentities", () => {
  it("reads and parses a file at the given path", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "parity-identity-"));
    tmpDirs.push(dir);
    const file = path.join(dir, "player-identities.json");
    await writeFile(file, JSON.stringify(VALID), "utf8");
    const identities = loadPlayerIdentities(file);
    expect(identities.get("annie christie")).toEqual({
      canonical: "annie christie",
      division: "women",
      status: "confirmed",
    });
  });

  it("names the shared data file in the default path", () => {
    expect(defaultPlayerIdentitiesPath()).toBe(
      path.resolve(process.cwd(), "../parity-data", "player-identities.json"),
    );
  });
});

const TEAM_VALID = {
  version: 1,
  teams: [
    {
      league: 23,
      canonical: "bop it! (Ben)",
      aliases: ["Mop it! (Moose)"],
    },
  ],
};

describe("parseTeamIdentities", () => {
  it("scopes every alias and canonical to its league", () => {
    const teams = parseTeamIdentities(TEAM_VALID);
    expect(teams.get("23:bop it! (Ben)")).toBe("bop it! (Ben)");
    expect(teams.get("23:Mop it! (Moose)")).toBe("bop it! (Ben)");
  });

  it("does not leak an alias into another league", () => {
    const teams = parseTeamIdentities(TEAM_VALID);
    expect(teams.get("24:Mop it! (Moose)")).toBeUndefined();
  });

  it("rejects a bad version", () => {
    expect(() => parseTeamIdentities({ version: 2, teams: [] })).toThrow(/version/);
  });

  it("rejects duplicate keys across entries", () => {
    expect(() =>
      parseTeamIdentities({
        version: 1,
        teams: [
          { league: 23, canonical: "One (A)" },
          { league: 23, canonical: "Two (B)", aliases: ["One (A)"] },
        ],
      }),
    ).toThrow(/duplicate/i);
  });

  it("rejects missing leagues", () => {
    expect(() => parseTeamIdentities({ version: 1, teams: [{ canonical: "One (A)" }] })).toThrow(/league/);
  });
});

describe("loadTeamIdentities", () => {
  it("reads and parses a file at the given path", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "parity-identity-"));
    tmpDirs.push(dir);
    const file = path.join(dir, "team-identities.json");
    await writeFile(file, JSON.stringify(TEAM_VALID), "utf8");
    const teams = loadTeamIdentities(file);
    expect(teams.get("23:Mop it! (Moose)")).toBe("bop it! (Ben)");
  });

  it("names the shared data file in the default path", () => {
    expect(defaultTeamIdentitiesPath()).toBe(
      path.resolve(process.cwd(), "../parity-data", "team-identities.json"),
    );
  });
});
