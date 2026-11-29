import { pressKey } from "dsp/dsp-loop-interface.ts";
import { im, ImCache } from "imcf";
import { imui, ROW } from "imcf/im-ui";
import { getKeyForKeyboardKey } from "state/keyboard-state.ts";
import {
    playFromCursor,
    playFromLastMeasure,
    setPlaybackSpeed,
    stopPlayback
} from "state/playing-pausing.ts";
import {
    FRACTIONAL_UNITS_PER_BEAT,
    getBpm,
    getBpmChangeItemBeforeBeats,
    getChartDurationInBeats,
    getLastMeasureBeats,
    getNextMeasureBeats,
    getPlaybackDuration,
    getTimeForBeats,
    isReadonlyChart,
    newTimelineItemBpmChange,
    newTimelineItemMeasure,
    newTimelineItemNote,
    sequencerChartInsertItems,
    sequencerChartRemoveItems,
    timelineMeasureAtBeatsIdx
} from "state/sequencer-chart.ts";
import {
    clearRangeSelection,
    deleteRange,
    getCurrentPlayingTimeIntoChart,
    getSelectionStartEndIndexes,
    getSequencerPlaybackOrEditingCursor,
    handleMovement,
    handleMovementAbsolute,
    hasRangeSelection,
    quantizeBeat,
    recomputeState,
    setCursorSnap,
    setTimelineNoteAtPosition,
    shiftItemsAfterCursor,
    transposeSelectedItems
} from "state/sequencer-state.ts";
import { APP_VIEW_PLAY_CHART, EditViewState } from "state/ui-state.ts";
import { clearArray, filterInPlace } from "utils/array-utils.ts";
import { getTime } from "utils/time.ts";
import { imSequencer } from "views/edit-view-sequencer.ts";
import {
    copyNotesToTempStore,
    GlobalContext,
    pasteNotesFromTempStore,
    redoSequencerEdit,
    setLoadSaveModalOpen,
    setViewChartSelect,
    undoSequencerEdit
} from "./app.ts";
import { imLoadSaveSidebar } from "./edit-view-load-save-sidebar.ts";
import { runSaveCurrentChartTask } from "./saving-chart.ts";

const OVERPLAY_MS = 1000;

function handleEditChartKeyDown(ctx: GlobalContext, editView: EditViewState): boolean {
    if (!ctx.keyPressState) return false;

    const {
        key, keyUpper, isRepeat,
        ctrlPressed, shiftPressed, altPressed,
        vAxis, hAxis,
        isPlayPausePressed,
        isLoadSavePressed,
    } = ctx.keyPressState;

    const { ui, sequencer, keyboard } = ctx;
    const chart = sequencer._currentChart;

    const loadSaveModal = ui.loadSave.modal;

    if (isLoadSavePressed && !loadSaveModal._open) {
        setLoadSaveModalOpen(ctx);
        return true;
    } 

    let hasShiftLeft = key === "<" || key === ",";
    let hasShiftRight = key === ">" || key === ".";
    if (shiftPressed && (hasShiftLeft || hasShiftRight)) {
        const amount = hasShiftRight ? sequencer.cursorSnap : -sequencer.cursorSnap;

        shiftItemsAfterCursor(sequencer, amount);

        return true;
    }

    if (ctrlPressed && (vAxis !== 0)) {
        const amount = vAxis > 0 ? 1 : -1;
        if (hasRangeSelection(sequencer)) {
            transposeSelectedItems(sequencer, amount)
        } 

        return true;
    }


    if (keyUpper === "Z" && ctrlPressed) {
        if (shiftPressed) {
            redoSequencerEdit(ctx);
        } else {
            undoSequencerEdit(ctx);
        } 
        return true;
    }

    if (keyUpper === "Y" && ctrlPressed) {
        redoSequencerEdit(ctx);
        return true;
    }


    const tildePressed = (key === "`" || key === "~");
    if (key === "Tab" || tildePressed) {
        if (sequencer.livePreview.items.length > 0) {
            // Add or delete the previewed notes to the sequencer depending on tab or ~, 
            // then push the cursor forwards
            let shouldDelete = tildePressed;
            if (!sequencer.playingId || !shouldDelete) {
                // Actually if we've just played this epic solo I dont want it
                // to get randomly deleted, soo maybe we just do nothing in this case.
                let pos = -1;
                for (const previewItem of sequencer.livePreview.items) {
                    const quantizedLength = quantizeBeat(sequencer, previewItem.note.length);
                    setTimelineNoteAtPosition(
                        chart,
                        previewItem.note.start,
                        quantizedLength,
                        previewItem.note.noteId,
                        !tildePressed,
                    );
                    pos = Math.max(pos, previewItem.note.start + quantizedLength);
                }

                if (pos !== -1) {
                    handleMovement(sequencer, pos - sequencer.cursor, false, false);
                }

                if (sequencer.playingId) {
                    // Only makes sense to clear the preview in the playing workflow.
                    // In the paused workflow I might want to press tab repeatedly to keep
                    // adding those notes.
                    clearArray(sequencer.livePreview.items);
                } else {
                    for (const item of sequencer.livePreview.items) {
                        item.note.start = sequencer.cursor;
                        item.note.length = sequencer.cursorSnap;
                    }
                }
            }
        } else {
            handleMovement(sequencer, (shiftPressed ? -1 : 1) * sequencer.cursorSnap, false, false);
        }

        return true;
    }

    if (key === "Delete") {
        if (hasRangeSelection(sequencer)) {
            const [start, end] = getSelectionStartEndIndexes(sequencer);
            if (start !== -1 && end !== -1) {
                deleteRange(chart, start, end);
                clearRangeSelection(sequencer, false);
                return true;
            }
        }
    }

    // need to move by the current beat snap.
    if (hAxis) {
        handleMovement(
            sequencer,
            hAxis * sequencer.cursorSnap,
            ctrlPressed,
            shiftPressed
        );

        return true;
    }

    // move back and forth between measures
    if (vAxis) {
        const cursorBeats = sequencer.cursor;

        let newPos;
        if (vAxis > 0) {
            newPos = getNextMeasureBeats(sequencer._currentChart, cursorBeats);
        } else {
            newPos = getLastMeasureBeats(sequencer._currentChart, cursorBeats);
        }

        handleMovementAbsolute(sequencer, newPos, shiftPressed);

        return true;
    }

    if (isRepeat) {
        return false;
    }

    if (isPlayPausePressed) {
        let startedPlaying = false;

        const isUserDriven = ui.currentView === APP_VIEW_PLAY_CHART;
        if (shiftPressed) {
            playFromLastMeasure(ctx, { isUserDriven });
            startedPlaying = true;
        } else {
            if (sequencer.playingId) {
                stopPlayback(ctx, true);
            } else {
                playFromCursor(ctx, { isUserDriven });
                startedPlaying = true;
            }
        }

        if (startedPlaying) {
            setPlaybackSpeed(ctx, ctrlPressed ? 0.5 : 1);
        }

        return true;
    }

    if (shiftPressed && (
        key === "!" || key === "1"
        || key === "@" || key === "2"
        || key === "#" || key === "3"
        // Nah if you want the weird divisors you'l have to set them manually with mouse clicks
        // || key === "$" || key === "4"
    )) {

        const cycleThroughCursorSnaps = (snaps: number[]) => {
            for (let i = 0; i < snaps.length; i++) {
                const curr = snaps[i];
                const nextSnap = snaps[(i + 1) % snaps.length];
                if (curr === sequencer.cursorSnap) {
                    setCursorSnap(sequencer, nextSnap);
                    return;
                }
            }

            setCursorSnap(sequencer, snaps[0]);
        }

        if (key === "!" || key === "1") {
            setCursorSnap(sequencer, FRACTIONAL_UNITS_PER_BEAT);
        } else if (key === "@" || key === "2") {
            cycleThroughCursorSnaps([
                FRACTIONAL_UNITS_PER_BEAT / 2,
                FRACTIONAL_UNITS_PER_BEAT / 4,
                FRACTIONAL_UNITS_PER_BEAT / 8,
                FRACTIONAL_UNITS_PER_BEAT / 16
            ]);
        } else if (key === "#" || key === "3") {
            cycleThroughCursorSnaps([
                FRACTIONAL_UNITS_PER_BEAT / 3,
                FRACTIONAL_UNITS_PER_BEAT / 6,
                FRACTIONAL_UNITS_PER_BEAT / 12,
            ]);
        } else if (key === "$" || key === "4") {
            cycleThroughCursorSnaps([
                Math.floor(FRACTIONAL_UNITS_PER_BEAT / 7),
                FRACTIONAL_UNITS_PER_BEAT / 9,
                Math.floor(FRACTIONAL_UNITS_PER_BEAT / 11),
                Math.floor(FRACTIONAL_UNITS_PER_BEAT / 13),
                Math.floor(FRACTIONAL_UNITS_PER_BEAT / 14),
                FRACTIONAL_UNITS_PER_BEAT / 15,
            ]);
        }

        return true;
    }

    if ((keyUpper === "C") && ctrlPressed) {
        const [startIdx, endIdx] = getSelectionStartEndIndexes(sequencer);
        return copyNotesToTempStore(ctx, startIdx, endIdx);
    }

    if ((keyUpper === "X") && ctrlPressed) {
        const [startIdx, endIdx] = getSelectionStartEndIndexes(sequencer);
        if (copyNotesToTempStore(ctx, startIdx, endIdx)) {
            deleteRange(chart, startIdx, endIdx);

            return true;
        }
        return false;
    }

    if ((keyUpper === "V") && ctrlPressed) {
        pasteNotesFromTempStore(ctx);
        return false;
    }

    if (key === "Escape") {
        if (sequencer.livePreview.items.length > 0) {
            clearArray(sequencer.livePreview.items);
            sequencer.livePreview._version += 1;
            return true;
        }

        if (sequencer.playingId) {
            stopPlayback(ctx);
            return true;
        }

        if (hasRangeSelection(sequencer)) {
            clearRangeSelection(sequencer, false);
            return true;
        }

        setViewChartSelect(ctx);
        return true;
    }

    if (key === "Home") {
        handleMovementAbsolute(sequencer, 0, shiftPressed);
        return true;
    }

    if (key === "End") {
        const end = getChartDurationInBeats(chart);
        handleMovementAbsolute(sequencer, end, shiftPressed);
        return true;
    }

    if (shiftPressed && (keyUpper === "M")) {
        const cursorStartBeats = sequencer.cursor;
        const idx = timelineMeasureAtBeatsIdx(chart, cursorStartBeats);
        if (idx === -1) {
            const start = sequencer.cursor;
            sequencerChartInsertItems(chart, [newTimelineItemMeasure(start)]);
        } else {
            const measure = chart.timeline[idx];
            sequencerChartRemoveItems(chart, [measure]);
        }
        return true;
    }

    if (shiftPressed && (keyUpper === "B")) {
        const start = sequencer.cursor;
        const bpmChange = getBpmChangeItemBeforeBeats(chart, start);
        if (bpmChange && start ===  bpmChange.start) {
            sequencerChartRemoveItems(chart, [bpmChange]);
        } else {
            const start = sequencer.cursor;
            const bpm = getBpm(bpmChange);
            const newBpmChange = newTimelineItemBpmChange(start, bpm);
            sequencerChartInsertItems(chart, [newBpmChange]);
        }
        return true;
    }

    const instrumentKey = getKeyForKeyboardKey(keyboard, key);
    if (instrumentKey) {
        // need to handle '/' even though it wasn't actually pressed.
        // hence not early returning on repeats

        // play the instrument
        {
            pressKey(instrumentKey.index, instrumentKey.noteId, isRepeat);
        }

        if (instrumentKey.noteId !== -1) {
            // insert notes into the sequencer
            if (!isRepeat) {
                // NOTE: this singular codepath actually supports two workflows:
                // 1) Having the editor paused, and incrementally committing notes
                // 2) Adding notes live while the music is already playing. 
                //      It's a lot harder to do this, but surely once you have
                //      enough skill, this would be a lot nicer of a way to play stuff.

                const cursorPos          = getSequencerPlaybackOrEditingCursor(sequencer);
                const cursorPosQuantized = quantizeBeat(sequencer, cursorPos);
                const noteItem           = newTimelineItemNote(instrumentKey.noteId, cursorPosQuantized, sequencer.cursorSnap);
                sequencer.livePreview.items.push({
                    note:      noteItem,
                    isPlaying: true,
                });

                if (!sequencer.playingId) {
                    filterInPlace(sequencer.livePreview.items, item => item.isPlaying);
                }

                sequencer.livePreview._version++;
            }
        }

        return true;
    }

    return false;
}


export const CHART_SAVE_DEBOUNCE_SECONDS = 0.5;

export function imEditView(c: ImCache, ctx: GlobalContext) {
    const { sequencer, ui } = ctx;

    const loadSaveModal = ui.loadSave.modal;
    const s = ui.editView;

    recomputeState(sequencer);

    if (
        sequencer._currentChart._lastUpdated !== sequencer._currentChart._lastUpdatedWithSave && 
        !isReadonlyChart(sequencer._currentChart)
    ) {
        sequencer._currentChart._lastUpdatedWithSave = sequencer._currentChart._lastUpdated;
        s.chartSaveTimerSeconds = CHART_SAVE_DEBOUNCE_SECONDS;
    }

    if (s.chartSaveTimerSeconds >= 0) {
        s.chartSaveTimerSeconds -= im.getDeltaTimeSeconds(c);
        if (s.chartSaveTimerSeconds < 0) {
            runSaveCurrentChartTask(ctx);
            s.chartSaveTimerSeconds = -1;
        }
    }

    const currentTime = getCurrentPlayingTimeIntoChart(sequencer);
    const duration = getPlaybackDuration(sequencer._currentChart);
    if (currentTime > duration + OVERPLAY_MS) {
        // stopPlayback(ctx);
    }

    imui.Begin(c, ROW); imui.Flex(c); {
        imSequencer(c, ctx);

        if (im.If(c) && loadSaveModal._open) {
            imLoadSaveSidebar(c, ctx);
        } im.IfEnd(c);
    } imui.End(c);

    // NOTE: we should actually handle keyboard input at the _end_, so that deeper components
    // can decide to handle inputs for themselves if they want. 
    // Not doing this in the other views yet, but that should change.
    if (!ctx.handled) {
        ctx.handled = handleEditChartKeyDown(ctx, s);
    }
}



