import { saveChart } from "state/data-repository";
import { isReadonlyChart, } from "state/sequencer-chart";
import { GlobalContext } from "./app";
import { then } from "utils/async-utils";

const saveTasks = new Set<number>();
export function isSavingAnyChart() {
    return saveTasks.size > 0;
}

export function runSaveCurrentChartTask(ctx: GlobalContext) {
    const sequencer = ctx.sequencer;
    const chart = sequencer._currentChart;
    if (isReadonlyChart(chart)) {
        // Shouldn't save charts without a valid id. It's probably a bundled chart
        return;
    }

    const editView = ctx.ui.editView;
    editView.chartSaveTimerSeconds = -1;

    saveTasks.add(chart.id);
    const save = saveChart(ctx.repo, chart);

    return then(() => saveTasks.delete(chart.id), save);
}

