import { DspInfo } from "dsp/dsp-loop.ts";
import { ScheduledKeyPress } from "dsp/dsp-loop-interface.ts";
import {
    CHART_STATUS_READONLY,
    CommandItem,
    FRACTIONAL_UNITS_PER_BEAT,
    getBeatIdxAfter,
    getBeatsForTime,
    getBeatsIndexesExclusive,
    getBpmChangeItemBeforeBeats,
    getChartDurationInBeats,
    getItemEndTime,
    getItemIdxAtBeat,
    getItemStartTime,
    getTimeForBeats,
    itemEnd,
    newChart,
    newTimelineItemNote,
    NoteItem,
    SequencerChart,
    sequencerChartInsertItems,
    sequencerChartRemoveItems,
    sortAndIndexTimeline,
    TIMELINE_ITEM_BPM,
    TIMELINE_ITEM_MEASURE,
    TIMELINE_ITEM_NOTE,
    TimelineItem,
    TimelineItemBpmChange,
    transposeItems,
} from "state/sequencer-chart.ts";
import { unreachable } from "utils/assert.ts";
import { GlobalContext } from "views/app.ts";
import { setSequencerStoppedPlaying } from "./playing-pausing.ts";
import { getTime } from "utils/time.ts";

export const SEQUENCER_ROW_COLS = 8;

// NOTE: probably schedulePlayback should return a PlayingId type.
let playingId = 0;
export function getNextPlayingId(): number {
    playingId += 1;
    let id = playingId;
    if (id > 10000000) {
        id = 1;
    }
    return id;
}

export type SequencerState = {
    cursor: number; 
    cursorSnap: number;

    isRangeSelecting: boolean;
    rangeSelectStart: number;
    rangeSelectEnd: number;

    currentHoveredTimelineItemIdx: number;

    // Used to handle a race condition between when the audio thread signals the main thread to stop playing, and
    // when the main thread issues a new request to play something. Sometimes the stop signal comes in _after_ we have
    // already started playing something new. If we simply say the id of the thing we stopped, then the main thread
    // can simply check currentPlayId <= stoppedId, and if its not true, can just ignore the event because it has issued something new.
    playingId: number;
    isPaused: boolean;
    playbackSpeed: number;
    startBeats: number;
    pausedPlaybackTime: number;
    startPlayingTime: number; // this is the time IRL we started playing, not the time along the timeline.seq

    playingTimeout: number;
    reachedLastNote: boolean;
    scheduledKeyPresses: ScheduledKeyPress[];
    scheduledKeyPressesFirstItemStart: number;
    scheduledKeyPressesPlaybackSpeed: number;

    livePreview: {
        // Allows us to play something in realtime, then 'commit' or 'reject' the outcome.
        // Disabled when this thing is empty.
        items: LivePreviewItem[];
        _version: number;
    }

    // Derived fields  
    _currentChart: SequencerChart;
    _trackIdx: number;
    _timelineTempBuffer: TimelineItem[];
    _nonOverlappingItems: NoteItem[][];
    _visitedBuffer: boolean[];
    _lastBpmChange: TimelineItemBpmChange | undefined;
    _time: number;

};

type LivePreviewItem = { 
    note: NoteItem;
    isPlaying: boolean;
}

export function getCursorStartTime(state: SequencerState): number {
    return getTimeForBeats(state._currentChart, state.cursor);
}

export function hasRangeSelection(state: SequencerState) {
    return state.rangeSelectStart !== -1 && state.rangeSelectEnd !== -1;
}

// TODO: ctx
export function getSelectionStartEndIndexes(state: SequencerState): [number, number] {
    const a = state.rangeSelectStart;
    const b = state.rangeSelectEnd;
    return getBeatsIndexesExclusive(state._currentChart, a, b);
}

export function clearRangeSelection(state: SequencerState, goBackToStart: boolean) {
    if (goBackToStart) {
        state.cursor = state.rangeSelectStart;
    }

    state.isRangeSelecting = false;
    state.rangeSelectStart = -1;
    state.rangeSelectEnd = -1;
}

export function setIsRangeSelecting(state: SequencerState, value: boolean) {
    if (state.isRangeSelecting === value) {
        return;
    }

    state.isRangeSelecting = value;
    if (state.isRangeSelecting) {
        state.rangeSelectStart = state.cursor;
        state.rangeSelectEnd = state.cursor;
    }
}

export function setCursorBeats(sequencer: SequencerState, beats: number) {
    sequencer.cursor = getSnappedBeats(beats, sequencer.cursorSnap);
}

export function getSnappedBeats(beats: number, cursorSnap: number) {
    return cursorSnap * Math.floor(beats / cursorSnap);
}

export function setCursorBeatsAndGridSnapAsRequired(sequencer: SequencerState, beats: number) {
    let wantedBeats = getSnappedBeats(beats, sequencer.cursorSnap);

    sequencer.cursor = wantedBeats;
}

export function setCursorSnap(sequencer: SequencerState, snap: number) {
    if (snap === 0 || Math.trunc(snap) !== snap) {
        snap = FRACTIONAL_UNITS_PER_BEAT / 4;
    }

    sequencer.cursorSnap = Math.floor(snap);
    sequencer.cursor = sequencer.cursorSnap * Math.round(sequencer.cursor / sequencer.cursorSnap)

    clearRangeSelection(sequencer, false);
}

export function getCurrentItemIdx(state: SequencerState): number {
    return getItemIdxAtBeat(state._currentChart, state.cursor);
}


// This method will insert a note with a particular length into an arbitrary position.
// if onOrOff is true, it will coalesce itself with any items of the same note.
// else, it union-differences itself from any notes of the same note. (there will only be one such note if all you do is call `setTimelineNoteAtPosition` all the time)
export function setTimelineNoteAtPosition(
    chart: SequencerChart,
    rangeStart: number, 
    rangeLen: number,
    noteId: number,
    onOrOff: boolean,
) {
    if (rangeLen <= 0) return;

    const timeline = chart.timeline;

    const rangeEnd = rangeStart + rangeLen;

    if (onOrOff) {
        const notesToRemove: NoteItem[] = [];

        let isNoteValid = true;
        let newNoteStartBeats = rangeStart;
        let newNoteEndBeats = rangeEnd;
        for (const item of timeline) {
            if (item.type !== TIMELINE_ITEM_NOTE) continue;
            if (item.noteId !== noteId) continue;

            // ignore notes that are not even in the range
            if (itemEnd(item) < rangeStart) continue;
            if (item.start > rangeEnd) break;

            if (item.start <= rangeStart && rangeEnd <= itemEnd(item)) {
                //    |-----------|
                //      |++++++|
                // => |-----------|  (don't add this note)
                isNoteValid = false;
                continue;
            } 

            if (item.start < newNoteStartBeats) {
                newNoteStartBeats = item.start;
            } else if (itemEnd(item) > newNoteEndBeats) {
                newNoteEndBeats = itemEnd(item);
            }

            notesToRemove.push(item);
        }

        sequencerChartRemoveItems(chart, notesToRemove);

        if (isNoteValid) {
            const newNoteStart = newNoteStartBeats;
            const newNoteLen = newNoteEndBeats - newNoteStartBeats;
            const newNote = newTimelineItemNote(noteId, newNoteStart, newNoteLen);

            sequencerChartInsertItems(chart, [newNote]);
        }
    } else {
        const notesToAdd: NoteItem[] = [];
        const notesToRemove: NoteItem[] = [];

        for (const item of timeline) {
            if (item.type !== TIMELINE_ITEM_NOTE) continue;
            if (item.noteId !== noteId) continue;

            // ignore notes that are not even in the range
            if (itemEnd(item) < rangeStart) continue;
            if (item.start > rangeEnd) break;

            if (rangeStart <= item.start && itemEnd(item) <= rangeEnd) {
                //    |------|
                //  |xxxxxxxxxxx|
                // => nothing - delete this item
                notesToRemove.push(item);
                continue;
            } 

            //    |-----------------------|  |  |--------------|      |      |-----------|
            //           |xxxxxxxxxxx|       |         |xxxxxxxxxxx|  | |xxxxxxxxxxx|
            // => |------|           |----|  |  |------|              |             |----|
            //
            // Turns out that all three cases can be handled by putting two if-statements one after the other

            const trimEndOfPrevNote = item.start < rangeStart;
            const trimStartOfLastNote = rangeEnd < itemEnd(item);
            if (trimEndOfPrevNote || trimStartOfLastNote) {
                notesToRemove.push(item);
            }

            if (trimEndOfPrevNote) {
                const newStart = item.start;
                const newLen = rangeStart - newStart;
                notesToAdd.push(newTimelineItemNote(item.noteId, newStart, newLen));
            }

            if (trimStartOfLastNote) {
                const newStart = rangeEnd;
                const newLen = itemEnd(item) - rangeEnd;
                notesToAdd.push(newTimelineItemNote(item.noteId, newStart, newLen));
            }
        }

        sequencerChartRemoveItems(chart, notesToRemove);
        sequencerChartInsertItems(chart, notesToAdd);
    }
}


export function recomputeSequencerState(sequencer: SequencerState) {
    // recompute current bpm
    {
        const startBeats = sequencer.cursor;
        sequencer._lastBpmChange = getBpmChangeItemBeforeBeats(sequencer._currentChart, startBeats);
    }
}

export function deleteRange(chart: SequencerChart, start: number, end: number) {
    const toRemove = chart.timeline.slice(start, end + 1).filter(item => item.type !== TIMELINE_ITEM_MEASURE);
    sequencerChartRemoveItems(chart, toRemove);
}


export function isItemPlaying(state: SequencerState, item: TimelineItem): boolean {
    if (item.type !== TIMELINE_ITEM_NOTE) {
        return false;
    }

    const currentTime = getCurrentPlayingTimeIntoScheduledKeys(state);
    if (currentTime < 0) {
        return false;
    }

    return getItemStartTime(item) <= currentTime && currentTime <= getItemEndTime(item);
}

export function newSequencerState(): SequencerState {
    const chart = newChart("Sequencer default chart");
    // prevent accidental saving
    chart._savedStatus = CHART_STATUS_READONLY;

    const sequencer: SequencerState = {
        _currentChart: chart,
        _trackIdx: 0,
        _timelineTempBuffer: [],
        _nonOverlappingItems: [],
        _visitedBuffer: [],

        cursor: 0,
        cursorSnap: FRACTIONAL_UNITS_PER_BEAT / 4,

        playingId: 0,
        isPaused: false,
        playbackSpeed: 1,
        startBeats: 0,
        pausedPlaybackTime: 0,
        startPlayingTime: 0,
        currentHoveredTimelineItemIdx: -1,

        isRangeSelecting: false,
        rangeSelectEnd: -1,
        rangeSelectStart: -1,

        scheduledKeyPresses: [],
        scheduledKeyPressesFirstItemStart: 0,
        scheduledKeyPressesPlaybackSpeed: 1,
        playingTimeout: 0,
        reachedLastNote: false,

        livePreview: {
            items: [],
            _version: 0,
        },

        _lastBpmChange: undefined,
        _time: 0,
    };

    return sequencer
}

export function syncPlayback(sequencer: SequencerState, dspInfo: DspInfo) {
    if (!sequencer.playingId) {
        return;
    }

    if (dspInfo.stoppedId) {
        if (dspInfo.stoppedId < sequencer.playingId) {
            // We've started playing something else, this event can be ignored
            console.log("[syncPlayback] ignored stop event");
            return;
        }

        // I think I want to allow playing way pastt hee nd. We can always press [home] to
        // return to the start. (sorry for people without a real keyboard, why are you evne
        // playing this game though)
        // setSequencerStoppedPlaying(sequencer);
        return;
    }

    const currentEstimatedScheduledTime = getCurrentPlayingTimeIntoScheduledKeysInternal(sequencer);

    sequencer.isPaused = dspInfo.isPaused;
    if (dspInfo.isPaused || (sequencer.playbackSpeed < 0.00001)) {
        sequencer.pausedPlaybackTime = dspInfo.scheduledPlaybackTime;
    } else if (sequencer.playingId) {
        // resync the current time with the DSP time. 
        // it's pretty imperceptible if we do it frequently enough, since it's only tens of ms.
        const difference = dspInfo.scheduledPlaybackTime - currentEstimatedScheduledTime;
        sequencer.startPlayingTime -= difference / sequencer.playbackSpeed;
    }
}

function getCurrentPlayingTimeIntoScheduledKeys(state: SequencerState): number {
    if (!state.playingId) return -10;
    return getCurrentPlayingTimeIntoScheduledKeysInternal(state);
}

export function getCurrentPlayingTimeIntoScheduledKeysInternal(sequencer: SequencerState): number {
    const playbackSpeed = sequencer.isPaused ? 0 : sequencer.playbackSpeed;
    return sequencer.pausedPlaybackTime + (performance.now() - sequencer.startPlayingTime) * playbackSpeed;
}

export function setSequencerPlaybackSpeed(sequencer: SequencerState, newSpeed: number) {
    sequencer.pausedPlaybackTime = getCurrentPlayingTimeIntoScheduledKeysInternal(sequencer);
    sequencer.startPlayingTime = performance.now();
    sequencer.playbackSpeed = newSpeed;
}

export function handleMovement(
    sequencer: SequencerState,
    amount: number,
    isCtrlPressed: boolean,
    isShiftPressed: boolean,
) {
    const chart = sequencer._currentChart;
    const currentBeats = sequencer.cursor;
    let moveToBeats = currentBeats;

    if (isCtrlPressed) {
        if (amount < 0) {
            // Move to the first object before this beat
            for (let i = chart.timeline.length - 1; i >= 0; i--) {
                const item = chart.timeline[i];
                if (item.start < currentBeats) {
                    moveToBeats = item.start;
                    break;
                }
            }
        } else if (amount > 0) {
            // Move to the first object after this beat
            for (let i = 0; i < chart.timeline.length; i++) {
                const item = chart.timeline[i];
                if (item.start > currentBeats) {
                    moveToBeats = item.start;
                    break;
                }
            }
        }
    } else {
        moveToBeats = currentBeats + amount;
    }

    handleMovementAbsolute(sequencer, moveToBeats, isShiftPressed);
}

export function handleMovementAbsolute(
    sequencer: SequencerState,
    newCursorPos: number,
    isShiftPressed: boolean,
) {
    setIsRangeSelecting(sequencer, isShiftPressed);

    setCursorBeatsAndGridSnapAsRequired(sequencer, newCursorPos);

    if (sequencer.isRangeSelecting) {
        sequencer.rangeSelectEnd = newCursorPos;
    }
}

export function getSequencerPlaybackOrEditingCursor(sequencer: SequencerState) {
    if (sequencer.playingId) {
        // move to where we're currently playing at all times
        return getCurrentPlayingBeats(sequencer);
    } 

    if (sequencer.isRangeSelecting) {
        return sequencer.rangeSelectEnd;
    }

    return sequencer.cursor;
}


export function getCurrentPlayingTimeIntoChart(sequencer: SequencerState): number {
    if (!sequencer.playingId) {
        return -10;
    }

    const relativeTime = getCurrentPlayingTimeIntoScheduledKeys(sequencer);
    return sequencer.scheduledKeyPressesFirstItemStart + relativeTime;
}

export function getCurrentPlayingBeats(sequencer: SequencerState): number {
    const currentTime = getCurrentPlayingTimeIntoChart(sequencer);
    const beats = getBeatsForTime(sequencer._currentChart, currentTime);
    return Math.round(beats);
}

export function recomputeState(sequencer: SequencerState) {
    recomputeSequencerState(sequencer);
}

export function isItemBeingPlayed(sequencer: SequencerState, item: TimelineItem): boolean {
    if (sequencer.playingId === 0) {
        return false;
    }

    const playbackTime = getCurrentPlayingTimeIntoChart(sequencer);
    return getItemStartTime(item) <= playbackTime && playbackTime <= getItemEndTime(item);
}

export function isItemRangeSelected(sequencer: SequencerState, item: TimelineItem): boolean {
    const start = sequencer.rangeSelectStart;
    const end = sequencer.rangeSelectEnd;
    const min = Math.min(start, end);
    const max = Math.max(start, end);

    return min <= item.start && item.start < max;
}

export type NoteMapEntry = { 
    noteId: number;
    items: NoteItem[];
    firstNoteItem: NoteItem | null;
    previewItems: NoteItem[];
};

export function getTimelineMusicNoteThreads(
    sequencer: SequencerState,
    startBeats: number,
    endBeats: number,
    dstNotesMap: Map<number, NoteMapEntry>,
    dstCommandsList: CommandItem[],
) {
    const chart = sequencer._currentChart;
    const timeline = chart.timeline;

    dstCommandsList.length = 0;
    for (const val of dstNotesMap.values()) {
        val.items.length = 0;
        val.previewItems.length = 0;
        val.firstNoteItem = null;
    }

    for (let i = 0; i < timeline.length; i++) {
        const item = timeline[i];
        if (itemEnd(item) < startBeats) continue;
        if (item.start > endBeats) break;

        if (
            item.type === TIMELINE_ITEM_BPM || 
            item.type === TIMELINE_ITEM_MEASURE
        ) {
            dstCommandsList.push(item);
            continue;
        }

        if (item.type === TIMELINE_ITEM_NOTE) {
            const entry = dstNotesMap.get(item.noteId) ?? {
                noteId: item.noteId,
                items: [],
                previewItems: [],
                firstNoteItem: null
            };

            entry.noteId = item.noteId;
            if (entry.firstNoteItem === null) entry.firstNoteItem = item;
            entry.items.push(item);

            dstNotesMap.set(item.noteId, entry);
            continue;
        }

        unreachable(item);
    }

    for (const item of sequencer.livePreview.items) {
        const noteItem = item.note;
        const noteId   = noteItem.noteId;

        const entry = dstNotesMap.get(noteId) ?? {
            noteId:        noteId,
            items:         [],
            previewItems:  [],
            firstNoteItem: null
        };

        entry.noteId = noteId; 
        if (entry.firstNoteItem === null) {
            entry.firstNoteItem = noteItem;
        }

        entry.previewItems.push(noteItem);

        dstNotesMap.set(noteId, entry);
    }
}


export function getTimelineNonOverappingThreads(
    timeline: TimelineItem[],
    startIdx: number,
    endIdx: number,
    dstThreads: TimelineItem[][],
    dstVisited: boolean[],
) {
    for (let i = 0; i < dstVisited.length; i++) {
        dstVisited[i] = false;
    }
    for (const thread of dstThreads) {
        thread.length = 0;
    }

    let threadIdx = 0;
    while (true) {
        if (dstThreads.length === threadIdx) {
            dstThreads.push([]);
        }
        const thread = dstThreads[threadIdx];
        threadIdx++;
        let lastItemEnd = -1;
        let noneVisited = true;

        for (let i = startIdx; i <= endIdx; i++) {
            const item = timeline[i];
            const start = item.start;

            if (dstVisited[i - startIdx]) {
                continue;
            }
            dstVisited[i - startIdx] = false;

            if (item.type !== TIMELINE_ITEM_NOTE) {
                continue;
            }

            if (start <= lastItemEnd) {
                continue;
            }

            lastItemEnd = itemEnd(item);
            thread.push(item);
            dstVisited[i - startIdx] = true;
            noneVisited = false;
        }

        if (noneVisited) {
            break;
        }
    }
}

export function getNonOverlappingThreadsSubset(
    srcThreads: NoteItem[][], 
    startBeats: number,
    endBeats: number,
    dstThreads: NoteItem[][],
) {
    for (const arr of dstThreads) {
        arr.length = 0;
    }

    // the letters closest to the center-line need to be the next letters  to press, and since this
    // component is positions on the left, it's going backwards.
    let dstThreadIdx = 0;
    for (const thread of srcThreads) {
        let hasItems = false;
        for (const item of thread) {
            if (itemEnd(item) < startBeats) continue;
            if (item.start > endBeats) break;

            if (!hasItems) {
                hasItems = true;
                if (dstThreads.length <= dstThreadIdx) {
                    dstThreads.push([]);
                }
            }

            dstThreads[dstThreadIdx].push(item);
        }

        if (hasItems) {
            dstThreadIdx++;
        }
    }
}

// Moves start/endpoints by some number of beats.
export function shiftItemsAfterCursor(s: SequencerState, amountBeats: number) {
    const cursorStart = s.cursor;
    const chart = s._currentChart;

    let toEdit = chart.timeline.filter(item => {
        if (item.start >= cursorStart) return true;
        if (item.type === TIMELINE_ITEM_NOTE) {
            if ((item.start + item.length) >= cursorStart) {
                return true;
            }
        }
        return false;
    });

    toEdit = sequencerChartRemoveItems(chart, toEdit);

    for (const item of toEdit) {
        if (item.start >= cursorStart) {
            item.start += amountBeats;
        } else if (item.type === TIMELINE_ITEM_NOTE) {
            const newLength = item.length + amountBeats;
            if (newLength > 0) {
                item.length = newLength;
            }
        }
    }

    s.cursor += amountBeats;

    sequencerChartInsertItems(chart, toEdit);
}

export function transposeSelectedItems(s: SequencerState, halfSteps: number) {
    const [startIdx, endIdx] = getSelectionStartEndIndexes(s);
    if (startIdx === -1 || endIdx === -1) {
        return;
    }

    transposeItems(s._currentChart, startIdx, endIdx, halfSteps);
}

export function setSequencerChart(sequencer: SequencerState, chart: SequencerChart) {
    sequencer._currentChart.cursor = sequencer.cursor;
    sequencer._currentChart = chart;
    sequencer.cursor = chart.cursor;
    sortAndIndexTimeline(sequencer._currentChart);
}

export function getCurrentChart(ctx: GlobalContext) {
    return ctx.sequencer._currentChart;
}

export function getCurrentChartOrNullIfLoading(ctx: GlobalContext) {
    return ctx.repo.charts.loading ? null : getCurrentChart(ctx);
}


// Almost like beat snapping, but we round to the next beat if we're close enough
// by a specific threashold, rather than flooring, ceiling or rounding
export function quantizeBeat(sequencer: SequencerState, beatLength: number) {
    const quantizedLengthLo = getSnappedBeats(beatLength, sequencer.cursorSnap)
    const quantizedLengthHi = quantizedLengthLo + sequencer.cursorSnap;
    let quantizedLength = quantizedLengthLo;
    const tolerance = sequencer.cursorSnap / 4;
    if (Math.abs(quantizedLengthHi - beatLength) < tolerance) {
        quantizedLength = quantizedLengthHi;
    }
    return quantizedLength;
}
