import { getAllBundledCharts, getAllBundledChartsMetadata } from "assets/bundled-charts.ts";
import { assert } from "utils/assert.ts";
import { join, loadedValue, Loading, mustGetLoadedValue, Result, then, trackTask, unwrapResult } from "utils/async-utils.ts";
import * as idb from "utils/indexed-db.ts";
import { utf16ByteLength } from "utils/utf8.ts";
import { EffectRackPreset, EffectRackPresetMetadata, effectRackPresetToMetadata, KeyboardConfig } from "./keyboard-config.ts";
import {
    CHART_STATUS_READONLY,
    CHART_STATUS_SAVED,
    CHART_STATUS_UNSAVED,
    compressChart,
    isBundledChartId,
    SequencerChart,
    SequencerChartCompressed,
    uncompressChart
} from "./sequencer-chart.ts";
import { getAllBundledEffectRacks, getAllBundledEffectRacksMetadata } from "assets/bundled-effect-racks.ts";

function logError(...messages: any[]) {
    console.error("[data-repository]", ...messages);
}

/////////////////////////////////////
// Data repository core utils


function compressedChartToMetadata(compressedChart: SequencerChartCompressed): SequencerChartMetadata {
    return {
        id:   compressedChart.i,
        name: compressedChart.n
    };
}

const tables = {
    chart:             idb.newMetadataPairTableDef("chart",         compressedChartToMetadata,  "i", "id"),
    keyboardPresets:   idb.newMetadataPairTableDef("keyboard",      keyboardConfigToMetadata,   "id", "id"),
    effectRackPresets: idb.newMetadataPairTableDef("effect_rack_2", effectRackPresetToMetadata, "id", "id"),
} as const satisfies idb.AllTables;

const tablesVersion = 9;


// This is actually the central place where we load/save all data. 
// This design may allow for smarter batching of saving/loading multiple different entities at once.
export type DataRepository = {
    db: IDBDatabase;
    tables: typeof tables;
    charts: {
        // Live array. Reference should not change randomly.
        allChartMetadata: SequencerChartMetadata[];
        loading: boolean;
    };
    effectRackPresets: {
        loading: boolean;
        groups: Map<string, EffectRackPresetMetadata[]>;
        // Like the list in tables.effectRackPresets, but sorted and possibly filtered.
        allEffectRackPresets: EffectRackPresetMetadata[];
    };
    keyboardConfigPresets: {
        groups: Map<string, KeyboardConfigMetadata[]>;
    };
};

export function initDataRepository() {
    const db = idb.openConnection("KeyboardRhythmGameIDB", tablesVersion, tables, {
        onBlocked(event: IDBVersionChangeEvent) {
            console.error("IDB blocked!", { event });
        },
        onUnexpectedlyClosed() {
            console.error("IDB unexpectedly closed!");
        }
    });

    return then(db => {
        if ("error" in db) {
            // The program simply cannot start without the database. 
            // I suppose we could run in 'new game' mode without any save data, but I'd rather not).
            // Imagine spending a bunch of time making a chart, and it didnt save. 
            // But we knew all along it wouldnt save. xd
            throw new Error(db.error);
        }

        const repo: DataRepository = {
            db: db.value,
            tables: tables,
            charts: {
                allChartMetadata: [],
                loading: false,
            },
            effectRackPresets: {
                allEffectRackPresets: [],
                groups: new Map(),
                loading: false,
            },
            keyboardConfigPresets: {
                groups: new Map(),
            }
        };

        updateAvailableMetadata(repo, []);

        return repo;
    }, db);
}

function repositoryReadTx(repo: DataRepository, tables: idb.AnyTableDef[]) {
    const tx = idb.newReadTransaction(repo.db, tables);
    return tx;
}

function repositoryWriteTx(repo: DataRepository, tables: idb.AnyTableDef[]) {
    const tx = idb.newWriteTransaction(repo.db, tables);
    return tx;
}

/////////////////////////////////////
// Charts

export function loadChartMetadataList(repo: DataRepository) {
    const tx = repositoryReadTx(repo, [tables.chart]);
    return loadChartMetadataListTx(repo, tx);
}

/**
 * The first time it's called, it may take some time.
 * From then onwards, all mutations get optimistically forked into a cache and the database, 
 * so subsequent calls should be relatively instant.
 */
export function loadChartMetadataListTx(repo: DataRepository, tx: idb.ReadTransaction): Loading<SequencerChartMetadata[]> {
    repo.charts.loading = true;
    const charts = idb.getAllMetadata(tx, tables.chart);

    return then(charts => {
        repo.charts.loading = false;
        updateAvailableMetadata(repo, charts);
        return charts;
    }, charts);
}

function updateAvailableMetadata(repo: DataRepository, metadata: SequencerChartMetadata[]) {
    const bundled = getAllBundledChartsMetadata();
    repo.charts.allChartMetadata.length = 0;
    repo.charts.allChartMetadata.push(
        ...metadata,
        ...bundled
    );
    repo.charts.allChartMetadata.sort((a, b) => {
        return a.name.localeCompare(b.name);
    });
}

export function cleanupChartRepo(repo: DataRepository) {
    let cleanedUp: any[] = [];

    const tx = repositoryWriteTx(repo, [tables.chart]);

    const metadatas = loadChartMetadataListTx(repo, tx)
    return then(metadatas => {
        const tasks = metadatas.map(chart => {
            const data = idb.getOne(tx, tables.chart.data, chart.id);
            return then(data => {
                if ("error" in data) {
                    console.error("Error with db cleanup: ", data.error);
                    return;
                };

                if (isBundledChartId(chart.id) || !data.value) {
                    cleanedUp.push(chart);
                    return idb.deleteOne(tx, tables.chart.metadata, chart.id);
                } 

                let modified = false;

                if (data.value.n.trim() !== data.value.n) {
                    data.value.n = data.value.n.trim();
                    modified = true;
                }

                if (modified) {
                    cleanedUp.push(chart);
                    return idb.putOne(tx, tables.chart.data, data.value);
                }
            }, data);
        });
        return join(tasks);
    }, metadatas);
}

export type SequencerChartMetadata = Pick<SequencerChart, "id" | "name">;


export function loadChart(repo: DataRepository, id: number): Loading<SequencerChart | undefined> {
    if (isBundledChartId(id)) {
        // Bundled charts will load substantially faster, since they ship with the game
        const bundled = getAllBundledCharts();
        const chart = bundled.find(c => c.id === id)

        let err = chart ? undefined : Error("Couldn't find bundled chart for id=" + id);
        if (err) {
            console.log(err);
        }

        return loadedValue(undefined);
    }

    // TODO: cache this codepath

    const tx = repositoryReadTx(repo, [tables.chart]);

    const compressedChart = idb.getData(tx, tables.chart, id);
    return then((compressedChart) => {
        if ("error" in compressedChart) return undefined;

        const chart = uncompressChart(compressedChart.value.data, CHART_STATUS_UNSAVED);
        return chart;
    }, compressedChart);
}

export function saveChart(repo: DataRepository, chart: SequencerChart) {
    if (isBundledChartId(chart.id)) {
        return loadedValue({ error: "Can't save a bundled chart. Copy it first" });
    }

    if (chart._savedStatus === CHART_STATUS_READONLY) {
        return loadedValue({ error: "Can't save a readonly chart. Copy it first" });
    }

    const tx = repositoryWriteTx(repo, [tables.chart]);

    const compressedChart = compressChart(chart);
    const saveTask = idb.saveData(tx, tables.chart, compressedChart);
    const task = then(result => {
        if ("error" in result) { error: result.error };

        if (chart._savedStatus === CHART_STATUS_UNSAVED) {
            chart._savedStatus = CHART_STATUS_SAVED;
        }

        const list = mustGetLoadedValue(tables.chart.metadataListLoad);
        updateAvailableMetadata(repo, list);

        return { value: true };
    }, saveTask);

    return trackTask("saveChart", task)
}

// Creates a chart, returns it's id
export function createChart(repo: DataRepository, chart: SequencerChart) {
    chart.name = chart.name.trim();

    const tx = repositoryWriteTx(repo, [tables.chart]);

    const data = compressChart(chart);

    const val = idb.createData(tx, tables.chart, data);
    const task: Loading<Result<SequencerChart>> = then(val => {
        if ("error" in val) {
            logError(val.error);
            return { error: val.error };
        }

        const metadata = val.value.metadata;

        assert(data.i > 0);
        chart.id = data.i;

        if (chart._savedStatus === CHART_STATUS_UNSAVED) {
            chart._savedStatus = CHART_STATUS_SAVED;
        }
        return { value: metadata };
    }, val);

    return trackTask("createChart", task);
}

export function deleteChart(repo: DataRepository, chartToDelete: SequencerChart) {
    if (chartToDelete._savedStatus === CHART_STATUS_READONLY) {
        logError("Can't delete a bundled chart");
        return;
    }

    if (chartToDelete.id <= 0) {
        // Our work here is done :)
        return;
    }

    const tx = repositoryWriteTx(repo, [tables.chart]);
    const task = idb.deleteData(tx, tables.chart, chartToDelete.id);
    trackTask("deleteChart", task);
}

export function findChartMetadata(repo: DataRepository, id: number): SequencerChartMetadata | undefined {
    return repo.charts.allChartMetadata.find(chart => chart.id === id);
}

/////////////////////////////////////
// Effects rack presets

export function loadAllEffectRackPresets(repo: DataRepository) {
    const tx = repositoryReadTx(repo, [tables.effectRackPresets])
    const list = idb.getAllMetadata(tx, tables.effectRackPresets);
    const task = then(list => {
        recomputeEffectRackPresets(repo);
        return list;
    }, list);
    return trackTask("loadAllEffectRackPresets", task);
}

export function loadEffectRackPreset(repo: DataRepository, meta: EffectRackPresetMetadata): Loading<EffectRackPreset | undefined> {
    if (meta.id < 0) {
        const bundled = getAllBundledEffectRacks();
        const preset = bundled.find(p => p.id === meta.id);
        if (!preset) {
            logError("Bundled preset not found: " + meta.id);
        }
        return loadedValue(preset);
    }

    const tx = repositoryReadTx(repo, [tables.effectRackPresets]);
    const preset = idb.getData(tx, tables.effectRackPresets, meta.id);
    const task = then(preset => {
        if ("error" in preset) {
            logError("We expected the preset to be present if you were able to have a reference to it's metadata object");
            return;
        }
        return preset.value.data;
    }, preset);

    return trackTask("loadEffectRackPreset", task);
}

export function createEffectRackPreset(repo: DataRepository, preset: EffectRackPreset) {
    const tx = repositoryWriteTx(repo, [tables.effectRackPresets]);
    const val = idb.createData(tx, tables.effectRackPresets, preset);
    const task = then((val) => {
        if ("error" in val) return val;
        recomputeEffectRackPresets(repo);
        return { value: val.value };
    }, val);
    return trackTask("createEffectRackPreset", task)
}

export function updateEffectRackPreset(repo: DataRepository, preset: EffectRackPreset) {
    const tx = repositoryWriteTx(repo, [tables.effectRackPresets]);
    const update = idb.updateData(tx, tables.effectRackPresets, preset);
    const task = then(() => {
        recomputeEffectRackPresets(repo);
    }, update);
    return trackTask("updateEffectRackPreset", task)
}

export function deleteEffectRackPreset(repo: DataRepository, preset: EffectRackPreset) {
    const tx = repositoryWriteTx(repo, [tables.effectRackPresets]);
    const deletion = idb.deleteData(tx, tables.effectRackPresets, preset.id);
    const task = then(() => {
        recomputeEffectRackPresets(repo);
    }, deletion)
    return trackTask("deleteEffectRackPreset", task)
}

function recomputeEffectRackPresets(repo: DataRepository) {
    const effectRackPresetsMetadata = mustGetLoadedValue(tables.effectRackPresets.metadataListLoad);
    repo.effectRackPresets.allEffectRackPresets = [
        ...effectRackPresetsMetadata,
        ...getAllBundledEffectRacksMetadata(),
    ];

    const presets = repo.effectRackPresets.allEffectRackPresets;
    presets.sort((a, b) => a.name.localeCompare(b.name));

    const groups = repo.effectRackPresets.groups;
    groups.clear();
    for (const preset of repo.effectRackPresets.allEffectRackPresets) {
        forEachPresetGroup(preset.name, group => {
            let presets = groups.get(group) ?? [];
            presets.push(preset);
            groups.set(group, presets);
        });
    }
}

export function forEachPresetGroup(name: string, iter: (group: string) => void) {
    let idx = 0;
    let inGroup = false;
    while (idx < name.length) {
        const startIdx = name.indexOf("[", idx);
        if (startIdx === -1) break;

        const endIdx = name.indexOf("]", startIdx);
        if (endIdx === -1) break;

        inGroup = true;
        iter(name.substring(startIdx, endIdx + 1));

        idx = endIdx + 1;
    }

    if (!inGroup) {
        iter(DEFAULT_GROUP_NAME);
    }
}

export const DEFAULT_GROUP_NAME = "ungrouped";

/////////////////////////////////////
// Keyboard Configs

export function loadAllKeyboardConfigPresets(repo: DataRepository) {
    const tx = repositoryReadTx(repo, [tables.keyboardPresets]);
    const list = idb.getAllMetadata(tx, tables.keyboardPresets);
    const task = then(list => {
        recomputeKeyboardConfigPresets(repo);
        return list;
    }, list);
    return trackTask("loadAllKeyboardConfigPresets", task);
}

// TODO: debounced, keyed on id
export function saveKeyboardConfig( repo: DataRepository, config: KeyboardConfig) {
    const tx = repositoryWriteTx(repo, [tables.keyboardPresets]);
    const update = idb.updateData(tx, tables.keyboardPresets, config);
    const task = then(() => {
        recomputeKeyboardConfigPresets(repo);
    }, update);
    return trackTask("saveKeyboardConfig", task);
}

export function createKeyboardConfigPreset(
    repo: DataRepository,
    preset: KeyboardConfig
): Loading<{ data: KeyboardConfig; metadata: KeyboardConfigMetadata } | undefined> {
    const tx = repositoryWriteTx(repo, [tables.keyboardPresets]);
    const val = idb.createData(tx, tables.keyboardPresets, preset);
    const task = then(val => {
        if ("error" in val) {
            logError(val.error);
            return undefined;
        } 

        recomputeKeyboardConfigPresets(repo);
        return val.value;
    }, val);
    return trackTask("createKeyboardConfigPreset", task);
}

export function loadKeyboardConfig(
    repo: DataRepository,
    metadata: KeyboardConfigMetadata
): Loading<{ data: KeyboardConfig; metadata: KeyboardConfigMetadata } | undefined> {
    const tx = repositoryReadTx(repo, [tables.keyboardPresets]);
    const data = idb.getData(tx, tables.keyboardPresets, metadata.id);
    const task = unwrapResult(data);
    return trackTask("loadKeyboardConfig", task);
}

export function deleteKeyboardConfig(repo: DataRepository, toDelete: KeyboardConfig) {
    let task;

    if (toDelete.id <= 0) {
        // Our work here is done :)
        task = loadedValue(undefined);
    } else {
        const tx = repositoryWriteTx(repo, [tables.chart]);
        const val = idb.deleteData(tx, repo.tables.chart, toDelete.id);
        task = then(() => {
            recomputeKeyboardConfigPresets(repo);
        }, val);
    }

    return task;
}

export type KeyboardConfigMetadata = {
    id: number;
    name: string;
    serializedBytes: number;
} & { readonly __KeyboardConfigMetadata: unique symbol; };

export function keyboardConfigToMetadata(config: KeyboardConfig): KeyboardConfigMetadata {
    let bytes = 0;
    for (const slot of config.synthSlots) {
        bytes += utf16ByteLength(slot.serialized);
    }

    return {
        id:   config.id,
        name: config.name,
        serializedBytes: bytes,
    } as KeyboardConfigMetadata;
}

function recomputeKeyboardConfigPresets(repo: DataRepository) {
    const groups = repo.keyboardConfigPresets.groups;
    groups.clear();
    const keyboadPresetsMetadata = mustGetLoadedValue(repo.tables.keyboardPresets.metadataListLoad);
    for (const preset of keyboadPresetsMetadata) {
        forEachPresetGroup(preset.name, group => {
            let presets = groups.get(group) ?? [];
            presets.push(preset);
            groups.set(group, presets);
        });
    }
}

/////////////////////////////////////
// Next section
