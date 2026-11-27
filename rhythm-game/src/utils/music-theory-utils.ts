export function beatsToMs(beats: number, bpm: number) {
    const bpms = bpm / 60 / 1000;
    return beats / bpms;
}

export function msToBeats(ms: number, bpm: number): number {
    const bpms = bpm / 60 / 1000;
    return ms * bpms;
}

// Each musical note has a frequency. The first or 0th musical note is a C0, which has a frequency of around 16.35hz.
// Each note after C0 (in half-steps) multiplies this frequency by the 12th root of two.
// TODO: source. because i did not make it up, actually

export const C_0 = 16.35;
export const TWELVTH_ROOT_OF_TWO = Math.pow(2, 1/12);

export function getNoteFrequency(index: number) {
    return C_0 * Math.pow(TWELVTH_ROOT_OF_TWO, index);
}

export function getNoteNumber(index: number) {
    return Math.floor(index / 12);
}

export const NOTE_DATA = [
    { letter: "C",  isSharp: false, },
    { letter: "C#", isSharp: true, },
    { letter: "D",  isSharp: false, },
    { letter: "D#", isSharp: true, },
    { letter: "E",  isSharp: false, },
    { letter: "F",  isSharp: false, },
    { letter: "F#", isSharp: true, },
    { letter: "G",  isSharp: false, },
    { letter: "G#", isSharp: true, },
    { letter: "A",  isSharp: false, },
    { letter: "A#", isSharp: true, },
    { letter: "B",  isSharp: false, },
];

export function getNoteLetter(index: number) {
    return NOTE_DATA[index % NOTE_DATA.length].letter;
}

export function getNoteIsSharp(index: number) {
    return NOTE_DATA[index % NOTE_DATA.length].isSharp;
}

export function getNoteText(index: number) {
    const number = getNoteNumber(index);
    return `${getNoteLetter(index)}${number}`;
}

export function getNoteIndex(noteLetter: string, noteNumber: number) {
    let baseIndex = -1;
    for (let i = 0; i < NOTE_DATA.length; i++) {
        if (NOTE_DATA[i].letter === noteLetter) {
            baseIndex = i;
            break;
        }
    }
    if (baseIndex === -1) {
        throw new Error("invalid note letter: " + noteLetter);
    }
    return baseIndex + noteNumber * 12
}

