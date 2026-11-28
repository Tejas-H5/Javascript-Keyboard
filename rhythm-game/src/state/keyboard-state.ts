import { getNoteIsSharp, getNoteText } from "utils/music-theory-utils.ts";
import { KEYBOARD_LAYOUT } from "./keyboard-config";
import { imdom, NormalizedKey } from "imcf";
import { imui } from "imcf/im-ui";
import { assert } from "utils/assert";

export type KeyboardState = {
    keys: InstrumentKey[][];
    flatKeys: InstrumentKey[];
    hasClicked: boolean;
    maxNoteIdx: number;
};

export type InstrumentKey = {
    keyboardKey: string;
    keyboardKeyNormalized: NormalizedKey;
    text: string;
    noteText: string;
    noteId: number;
    cssColours: {
        light: string;
        normal: string;
        dark: string;
    };

    // this is the index from 0 -> flatKeys.length - 1
    index: number;
    remainingDuration: number;
}


export function getKeyForNote(state: KeyboardState, noteId: number): InstrumentKey | undefined {
    return state.flatKeys.find(k => k.noteId === noteId);
}

function getLowerCase(key: string) {
    switch (key) {
        case "!": return "1";
        case "@": return "2";
        case "#": return "3";
        case "$": return "4";
        case "%": return "5";
        case "^": return "6";
        case "&": return "7";
        case "*": return "8";
        case "(": return "9";
        case ")": return "0";
        case "_": return "-";
        case "+": return "=";
        case "{": return "[";
        case "}": return "]";
        case "|": return "\\";
        case ":": return ";";
        case "\"": return "'";
        case ">": return ".";
        case "<": return ",";
        case "?": return "/";
    }

    return key.toLowerCase();
}

export function getKeyForKeyboardKey(state: KeyboardState, key: string): InstrumentKey | undefined {
    return state
        .flatKeys
        .find(k => k.keyboardKeyNormalized === imdom.getNormalizedKey(key));
}

function newKey(k: string): InstrumentKey {
    const key = 
        k === "↵" ? "Enter" : 
        k === "^" ? "RShift" :
        k.toLowerCase();

    return {
        keyboardKey: key,
        keyboardKeyNormalized: imdom.getNormalizedKey(key),
        text: k[0].toUpperCase() + k.substring(1),
        noteText: "",
        index: -1,
        noteId: 0,
        remainingDuration: 0,
        cssColours: {
            light: "",
            normal: "",
            dark: "",
        },
    };
}

const OCTAVE_NUM_NOTES = 12;
export const BASE_NOTE = OCTAVE_NUM_NOTES * 3;
export const NUM_SAMPLES = 6;

export function newKeyboardState(): KeyboardState {
    const keys: InstrumentKey[][] = [];
    const flatKeys: InstrumentKey[] = [];
    let maxNoteIdx = 0;

    const pianoKeys = KEYBOARD_LAYOUT
        .map(line => line.split("").map(newKey));

    // initialize keys
    {
        keys.push(...pianoKeys);

        {
            // This layout was the result of a lot of experimentation and thought. 
            // I am actually quite happy with it, and I won't be changing it or allowing for customisation.

            // If we sequentially allocate all our notes by iterating every column per row,
            // there are 4 points where you need to remember to 'transition' from one side
            // of the keyboard to the other despite the notes increasing (10 -> 11, 20 -> 21, etc):
            //
            // 1, 2, 3, 4, ... 10, 
            //  11, 12, 13, ... 20,
            //   21, 22, 23, ... 30,        // (there arent actually 10 keys per keyboard row, it's just easier for me to draw the ascii diagram like this)
            //    31, 32, 33, ... 40,
            //
            // It's far more intuitive to just have the left side of the keyboard
            // be low notes and the right side of the keyboard be high notes. 
            // We can achieve this by allocating notes by iterating every row per column instead!
            //
            // 1 5
            //  2 6
            //   3 7 
            //    4 8 ....
            //
            // However, we arrive at another problem. Transitioning from the top row to the 
            // bottom row (i.e note 5 to note 4 in the example above), while more spatially intuitive, is still a pain for my hand to do. 
            // A tradeoff is to sequentually allocate every row per column, once for
            // the top tow rows and again for the bottom two rows:
            //
            // 1 3 5 7 ... 17 19
            //  2 4 6 8 ... 18 20
            // 21 23 ... 37 39
            //  22 24 ... 38 40
            //
            // This was the best layout so far. People who already knew piano could even play it a bit.
            // I think this is because it was coincidentally arranged a bit like a piano, but
            // not quite. A proper piano puts sharps on black keys and non-sharps on whites,
            // but here we alternated ever note. A more familiar and useful layout, then,
            // would be to copy how a piano does it.
            // It's a bit obvious in hindsight, but that is what we're doing now:
            //
            // - 2 4 - 7 9 11 - ...
            //  1 3 5 6 8 10 12 13 ...
            //  ...
            //
            // Some keys are actually dead now! We could use them for other things later.
            // This sounds like keys are being wasted, but it has some interesting consequences.
            // Songs transcribed at the wrong key can actually be transposed up/down such 
            // that you're no longer using sharps and this can make the exact same 
            // song at least in terms of relative pitches much easier to play - 
            // The transition from E -> F is the same as F -> F# for example so
            // if the song has a lot of F -> F# transitions, transposing it down
            // one semitone can make those transitions E -> F instead.

            let totalNumCols = 0;
            for (const row of pianoKeys) {
                totalNumCols = Math.max(totalNumCols, row.length)
            }
            assert(totalNumCols > 0);

            assert(pianoKeys.length === 4)

            const rowNoteIndexOffsets = [
                // Zeroes indicate dead keys (maybe we can repurpose them for precussive things later?)
                // 1s indicate actual notes that we want to allocate
                /**/[0, 1, 1, 0, 1, 1, 1 ],
                /*  */[1, 1, 1, 1, 1, 1, 1 ],
            ];
            const offsetsLen = rowNoteIndexOffsets[0].length;

            let noteIndex = BASE_NOTE;
            let flatIdx = 0;
            for (let rowOffset = 0; rowOffset <= 2; rowOffset += 2) {
                for (let colIdx = 0; colIdx < totalNumCols; colIdx++) {
                    for (let rowIdxOff = 0; rowIdxOff < 2; rowIdxOff++) {
                        const rowIdx = rowOffset + rowIdxOff;
                        const row = pianoKeys[rowIdx];
                        if (!row) continue;

                        const key = row[colIdx];
                        if (!key) break;

                        const noteOffset 
                            = rowNoteIndexOffsets [flatIdx % 2][Math.floor(flatIdx / 2) % offsetsLen];

                        flatIdx += 1;
                        flatKeys.push(key);

                        if (noteOffset !== 0) {
                            key.noteText = getNoteText(noteIndex);
                            key.noteId = noteIndex;
                            maxNoteIdx = noteIndex;
                            noteIndex += 1
                        } else {
                            key.noteText = "-"
                            key.noteId = -1;
                        }
                    }
                }
            }
        }

        for (let i = 0; i < flatKeys.length; i++) {
            // re-index the things
            flatKeys[i].index = i;

            // colors!
            flatKeys[i].cssColours.normal = "" + imui.newColorFromHsv(((2 * i + 1) / flatKeys.length) % 1, 1, 0.5);
            flatKeys[i].cssColours.light = "" + imui.newColorFromHsv(((2 * i + 1) / flatKeys.length) % 1, 1, 0.75);
            flatKeys[i].cssColours.dark = "" + imui.newColorFromHsv(((2 * i + 1) / flatKeys.length) % 1, 1, 0.25);
        }
    }

    return {
        keys,
        flatKeys,
        hasClicked: false,
        maxNoteIdx,
    };
}

export function sampleToNoteIdx(sampleIdx: number) {
    return BASE_NOTE + sampleIdx;
}

// Allows our 'note index' to be a number, while also allowing us to override various samples.
export function getSampleIdx(noteIdx: number): number {
    const sampleLow = BASE_NOTE;
    const sampleHi = BASE_NOTE + NUM_SAMPLES;
    if (noteIdx < sampleHi) {
        return noteIdx - sampleLow;
    }
    return -1;
}

export function getMusicNoteText(noteId: number) {
    const sample = getSampleIdx(noteId);
    if (sample !== -1) {
        return "sample " + sample;
    }
    return getNoteText(noteId);
}


export function getBottomRowStartRowNoteId(keyboard: KeyboardState): number {
    return keyboard.keys[2][0].noteId;
}


export function getLowestNoteId(keyboard: KeyboardState): number {
    return keyboard.flatKeys[0].noteId;
}

export function getHighestNoteId(keyboard: KeyboardState): number {
    return keyboard.flatKeys[keyboard.flatKeys.length - 1].noteId;
}
