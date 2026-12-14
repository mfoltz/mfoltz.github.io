import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildBloodHuntsMapSnapshot, nameKeyToLocalizationGuid, type BloodHuntsMapSnapshot } from "./blood-hunts";
import type { DbEntityDetail, DbIndexEntry } from "../src/types/db";

type TestCase = {
  name: string;
  run: () => void | Promise<void>;
};

const tests: TestCase[] = [];

function test(name: string, run: TestCase["run"]) {
  tests.push({ name, run });
}

async function withSourceFile(raw: unknown, run: (sourceFile: string) => Promise<void>): Promise<void> {
  const tmp = await mkdtemp(path.join(tmpdir(), "blood-hunts-"));
  try {
    const sourceFile = path.join(tmp, "BloodHuntsDataAuthoring.json");
    await writeFile(sourceFile, `${JSON.stringify(raw, null, 2)}\n`);
    await run(sourceFile);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function validSource(overrides: Record<string, unknown> = {}) {
  return {
    m_GameObject: { m_PathID: 123 },
    VBloodDatas: [
      {
        Level: 53,
        HideLevel: 1,
        PrefabGUID: { _Value: 795262842 },
        Name: { Key: { _a: 1819955650, _b: -1253071585, _c: 362143916, _d: 236122505 } },
        AssetGuid: "must-not-be-promoted",
        SpritePathID: 987
      }
    ],
    ...overrides
  };
}

async function buildFixture(sourceFile: string, overrides: Partial<Parameters<typeof buildBloodHuntsMapSnapshot>[0]> = {}) {
  return await buildBloodHuntsMapSnapshot({
    sourceFile,
    sourceRef: "MonoBehaviour/BloodHuntsDataAuthoring.json",
    prefabByGuid: new Map([[795262842, "CHAR_Vampire_IceRanger_VBlood"]]),
    localizedNamesByGuid: { "795262842": "General Elena the Hollow" },
    localizedTextByGuid: { "c2517a6c-1fa5-4fb5-ace0-951589f1120e": "General Elena the Hollow" },
    npcDisplayByPrefab: { CHAR_Vampire_IceRanger_VBlood: { displayNameEn: "General Elena the Hollow" } },
    prefabSourceRef: "data/prefabs/All.json",
    localizedNameSourceRef: "data/enrichment/prefab-localization.json:namesByGuid",
    localizedTextSourceRef: "Bloodcraft/Resources/Localization/English.json:Nodes",
    npcDisplaySourceRef: "data/enrichment/npc-display-map.json",
    ...overrides
  });
}

test("nameKeyToLocalizationGuid converts Unity localization key chunks to canonical GUID text", () => {
  assert.equal(
    nameKeyToLocalizationGuid({ _a: 1819955650, _b: -1253071585, _c: 362143916, _d: 236122505 }),
    "c2517a6c-1fa5-4fb5-ace0-951589f1120e"
  );
});

test("buildBloodHuntsMapSnapshot keys rows only by PrefabGUID._Value", async () => {
  await withSourceFile(validSource(), async (sourceFile) => {
    const snapshot = await buildFixture(sourceFile);
    assert.deepEqual(Object.keys(snapshot.entriesByGuid), ["795262842"]);
    assert.equal(snapshot.entriesByGuid["795262842"].guid, 795262842);
    assert.equal(snapshot.entriesByGuid["795262842"].prefab, "CHAR_Vampire_IceRanger_VBlood");
  });
});

test("buildBloodHuntsMapSnapshot converts HideLevel to boolean and records source value", async () => {
  await withSourceFile(validSource(), async (sourceFile) => {
    const snapshot = await buildFixture(sourceFile);
    const entry = snapshot.entriesByGuid["795262842"];
    assert.equal(entry.bloodHuntHideLevel, true);
    assert.equal(entry.provenance.hideLevelSourceValue, 1);
  });
});

test("buildBloodHuntsMapSnapshot stores source-backed nameLocalizationGuid", async () => {
  await withSourceFile(validSource(), async (sourceFile) => {
    const snapshot = await buildFixture(sourceFile);
    const entry = snapshot.entriesByGuid["795262842"];
    assert.equal(entry.nameLocalizationGuid, "c2517a6c-1fa5-4fb5-ace0-951589f1120e");
  });
});

test("buildBloodHuntsMapSnapshot requires source-backed prefab, localization, and NPC display joins", async () => {
  await withSourceFile(validSource(), async (sourceFile) => {
    await assert.rejects(
      () => buildFixture(sourceFile, { prefabByGuid: new Map() }),
      /missing prefab join/
    );
    await assert.rejects(
      () => buildFixture(sourceFile, { localizedNamesByGuid: {} }),
      /missing localized name join/
    );
    await assert.rejects(
      () => buildFixture(sourceFile, { localizedTextByGuid: {} }),
      /missing localized text join/
    );
    await assert.rejects(
      () => buildFixture(sourceFile, { localizedTextByGuid: { "c2517a6c-1fa5-4fb5-ace0-951589f1120e": "Wrong Name" } }),
      /localized text mismatch/
    );
    await assert.rejects(
      () => buildFixture(sourceFile, { npcDisplayByPrefab: {} }),
      /missing NPC display join/
    );
  });
});

test("buildBloodHuntsMapSnapshot does not promote Unity asset or UI fields", async () => {
  await withSourceFile(validSource(), async (sourceFile) => {
    const snapshot = await buildFixture(sourceFile);
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes("AssetGuid"), false);
    assert.equal(serialized.includes("m_PathID"), false);
    assert.equal(serialized.includes("SpritePathID"), false);
    assert.equal(serialized.includes("Portrait"), false);
    assert.equal(serialized.includes("Icon"), false);
  });
});

test("generated V Blood details and browse rows agree with boss levels, including client-only records", async () => {
  const json = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, "utf8"));
  const hunts = await json<BloodHuntsMapSnapshot>("data/enrichment/blood-hunts-map.json");
  const index = await json<DbIndexEntry[]>("public/data/db/npcs/index.json");
  const rows = new Map(await Promise.all(index.map(async entry => {
    const detail = await json<DbEntityDetail>(`public/data/db/npcs/by-slug/${entry.slug}.json`);
    return [detail.prefab, { entry, detail }] as const;
  })));

  // The hunt snapshot predates the Blackfang bosses and several level changes.
  const bosses = new Set(Object.values(hunts.entriesByGuid).map(hunt => hunt.prefab));
  bosses.add("CHAR_Blackfang_CarverBoss_VBlood");
  bosses.add("CHAR_Blackfang_Valyr_VBlood");
  bosses.add("CHAR_Blackfang_Morgana_VBlood");
  for (const prefab of bosses) {
    const row = rows.get(prefab);
    assert.ok(row, prefab);
    const source = await readFile(`content/prefabs/${prefab}.md`, "utf8");
    const level = Number(source.match(/ProjectM\.UnitLevel\].*\s+- `Level: (\d+)`/)?.[1]);
    assert.ok(level > 0, prefab);
    for (const record of [row.entry, row.detail]) {
      assert.equal(record.npcLevel, level, prefab);
      assert.equal(record.isVBlood, true, prefab);
      assert.equal(record.npcKind, "V Blood Boss", prefab);
      assert.equal(record.npcBloodType, "V Blood", prefab);
      assert.ok(record.categories?.includes("VBlood"), prefab);
    }
    assert.ok(row.detail.summary?.includes(`V Blood Boss • level ${level} • V Blood`), prefab);
  }

  // One has VBloodUnit and the other has VBloodConsumeSource. Neither is a boss.
  for (const prefab of ["CHAR_Bandit_Foreman_VBlood_GateBoss_Minor", "CHAR_Gloomrot_RailgunSergeant_Minion"]) {
    assert.equal(rows.get(prefab)?.entry.isVBlood, false, prefab);
    assert.equal(rows.get(prefab)?.detail.isVBlood, false, prefab);
  }
});

async function main() {
  for (const { name, run } of tests) {
    await run();
    console.log(`ok - ${name}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
