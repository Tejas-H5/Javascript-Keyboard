import { imInfiniteProgress } from "app-components/infinite-progress";
import { imModalBegin, imModalEnd } from "app-components/modal";
import { imTextInputOneLine } from "app-components/text-input-one-line";
import { imButtonIsClicked } from "components/button";
import { im, ImCache, imdom } from "imcf";
import { COL, cssVars, imui, PX, ROW } from "imcf/im-ui";
import { createChart, deleteChart, saveChart } from "state/data-repository";
import { CHART_STATUS_SAVED, CHART_STATUS_UNSAVED, newChart, whyCantIDeleteTheChart } from "state/sequencer-chart";
import { NAME_OPERATION_COPY, NAME_OPERATION_CREATE, NAME_OPERATION_DELETE, NAME_OPERATION_RENAME, OperationType, UpdateModalState } from "state/ui-state";
import { assert, unreachable } from "utils/assert";
import { Loading, Result, then, trackTask } from "utils/async-utils";
import { GlobalContext, setCurrentChartMeta } from "./app";
import { cssVarsApp } from "./styling";

function getButtonText(o: OperationType): string {
    switch(o) {
        case NAME_OPERATION_CREATE: return "Create";
        case NAME_OPERATION_COPY:   return "Copy";
        case NAME_OPERATION_RENAME: return "Rename";
        case NAME_OPERATION_DELETE: return "Delete";
    }
}

// TODO: retest

export function imUpdateModal(c: ImCache, ctx: GlobalContext, s: UpdateModalState) {
    let doAction = false;
    let escape = false;

    imModalBegin(c); {
        if (im.IsFirstRender(c)) {
            imdom.setStyle(c, "zIndex", "100");
        }

        imui.Begin(c, COL); imui.Bg(c, cssVars.bg); imui.Padding(c,10, PX, 10, PX, 10, PX, 10, PX); {
            if (im.If(c) && !s.isUpdating) {
                imui.Begin(c, ROW); imui.Justify(c); {
                    imdom.Str(c, s.message);
                } imui.End(c);

                imui.Begin(c, ROW); imui.Justify(c); imui.Align(c); imui.Gap(c, 10, PX); {
                    if (im.If(c) && s.operation !== NAME_OPERATION_DELETE) {
                        imdom.Str(c, "Enter new name: ");

                        const ev = imTextInputOneLine(c, s.newName ?? "")
                        if (ev) {
                            if (ev.newName !== undefined) {
                                s.newName = ev.newName;
                            }
                            if (ev.submit || ev.cancel) {
                                doAction = true;
                                ctx.handled = true;
                            }
                        }

                        if (im.If(c) && s.error) {
                            imui.Begin(c, ROW); imui.Fg(c, cssVarsApp.error); {
                                imdom.Str(c, s.error);
                            } imui.End(c);
                        } im.IfEnd(c);

                        if (imButtonIsClicked(c, getButtonText(s.operation))) {
                            doAction = true;
                        }

                        if (imButtonIsClicked(c, "Cancel")) {
                            escape = true;
                        }
                    } else {
                        im.Else(c);

                        const cantDelete = whyCantIDeleteTheChart(ctx, s.chartToUpdate);
                        if (im.If(c) && !cantDelete) {
                            if (imButtonIsClicked(c, "Delete")) {
                                doAction = true;
                            }
                        } im.IfEnd(c);

                        if (imButtonIsClicked(c, "Cancel")) {
                            escape = true;
                        }
                    } im.IfEnd(c);


                } imui.End(c);
            } else {
                im.IfElse(c);

                imui.Begin(c, ROW); imui.Justify(c); {
                    imdom.Str(c, s.message);
                } imui.End(c);

                imInfiniteProgress(c);
            } im.IfEnd(c);
        } imui.End(c);
    } imModalEnd(c);

    if (!ctx.handled && ctx.keyPressState) {
        if (ctx.keyPressState.key === "Enter") {
            doAction = true;
            ctx.handled = true;
        } else if (ctx.keyPressState.key === "Escape") {
            escape = true;
            ctx.handled = true;
        }
    }

    if (doAction) {
        handleCreateCopyOrRenameChart(ctx, s);
    } else if (escape) {
        if (!s.isUpdating) {
            ctx.ui.updateModal = null;
        } else {
            // Shouldn't abort this operation mid-way through.
        }
    } 

    // Block other UI while open
    ctx.handled = true;
}

function handleCreateCopyOrRenameChart(ctx: GlobalContext, s: UpdateModalState) {
    if (s.isUpdating) return;

    s.error = null;

    let cb = (val: Result<boolean>) => {
        s.message = "";
        ctx.ui.updateModal = null;
    };


    let needsNewName = false;
    switch (s.operation) {
        case NAME_OPERATION_RENAME: needsNewName = true; break;
        case NAME_OPERATION_CREATE: needsNewName = true; break;
        case NAME_OPERATION_COPY:   needsNewName = true; break;
        case NAME_OPERATION_DELETE: needsNewName = false; break;
        default: unreachable(s.operation);
    }

    if (needsNewName) {
        s.newName = s.newName.trim();
        if (!s.newName) {
            const message = "Your name is empty";
            console.error(message);
            return cb({ error: message });
        }
    }

    const charts = ctx.repo.charts.allChartMetadata;
    const existing = charts.find(c => c.name === s.newName);
    if (existing) {
        return cb({ error: "A chart with this name already exists" });
    }

    // Figure out the message, clear the message
    {
        switch (s.operation) {
            case NAME_OPERATION_RENAME:
                s.message = "Renaming [" + s.chartToUpdate.name + " -> " + s.newName + "] ...";
                break;
            case NAME_OPERATION_CREATE:
                s.message = "Creating " + s.newName + "] ...";
                break;
            case NAME_OPERATION_COPY:
                s.message = "Copying [" + s.chartToUpdate.name + " -> " + s.newName + "] ...";
                break;
            case NAME_OPERATION_DELETE:
                s.message = "Deleting [" + s.chartToUpdate.name + "] ...";
                break;
            default: unreachable(s.operation);
        }
    }

    let task: Loading<any>;
    switch (s.operation) {
        case NAME_OPERATION_RENAME: {
            s.chartToUpdate.name = s.newName;
            if (s.chartToUpdate._savedStatus === CHART_STATUS_SAVED) {
                s.chartToUpdate._savedStatus = CHART_STATUS_UNSAVED;
            }

            task = saveChart(ctx.repo, s.chartToUpdate);
        } break;
        case NAME_OPERATION_CREATE: {
            const toCreate = newChart(s.newName);

            const create = createChart(ctx.repo, toCreate);
            task = then((created) => {
                if ("error" in created) {
                    return cb({ error: "Failed to create chart" });
                }

                const setOp = setCurrentChartMeta(ctx, created.value);
                then(() => {
                    ctx.ui.updateModal = null;
                }, setOp);
            }, create);
        } break;
        case NAME_OPERATION_COPY: {
            const toCopy = { ...s.chartToUpdate };
            toCopy.id = -1;
            toCopy.name = s.newName;
            toCopy._savedStatus = CHART_STATUS_UNSAVED;

            const created = createChart(ctx.repo, toCopy);
            task = then(created => {
                if (!created) {
                    return cb({ error: "Failed to copy chart" });
                }

                ctx.ui.updateModal = null;
                return cb({ value: true });
            }, created);
        } break;
        case NAME_OPERATION_DELETE: {
            const whyNot = whyCantIDeleteTheChart(ctx, s.chartToUpdate);
            if (whyNot) {
                return cb({ error: whyNot });
            }

            const availableCharts = ctx.repo.charts.allChartMetadata;
            const idx = availableCharts.findIndex(c => c.name === s.chartToUpdate.name);
            assert(idx !== -1);

            const deletion = deleteChart(ctx.repo, s.chartToUpdate);
            task = then(() => {
                let nextIdx = idx;
                if (nextIdx === availableCharts.length) {
                    nextIdx -= 1;
                }
                if (nextIdx === -1) {
                    return { value: true };
                }

                const setOp = setCurrentChartMeta(ctx, availableCharts[nextIdx]);
                return then(() => {
                    return { value: true };
                }, setOp);
            }, deletion);
        } break;
        default: {
            unreachable(s.operation);
        }
    }

    return trackTask("handleCreateCopyOrRenameChart " + s.message, task);
}

