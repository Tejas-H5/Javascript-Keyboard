export const IS_PROD = import.meta.env.IS_PROD;

export const ON_EVERYWHERE = 1;
export const ON = IS_PROD ? 0 : 1;
export const OFF = 0;

type Flag = 0 | 1;

export function getSpeed(val: number) {
    if (IS_PROD) return 1;
    return val;
}

export type DebugFlags = {
    testEditView: Flag;
    testLoadSave: Flag;

    testEditViewExport: Flag;
    testEditViewImport: Flag;
    testCopyModal: Flag;
    testChart: string;
    debuUndoBuffer: Flag;
    testChartSelectView: Flag;
    testPracticeMode: Flag;

    testGameplay: Flag;
    testGameplaySpeed: number;
    testResultsView: Flag;

    testFixDatabase: Flag;

    testSoundLab: Flag;
    testSoundLabEditingKeyboardConfig: Flag;
    testSoundLabAllEffectRackEffects: Flag;
    testSoundLabEditKeyboard: string;
    testSoundLabEditPreset: string;

    testAsync: Flag;
    testAsyncALittle: Flag;

    testUnitTests: Flag;
};

export const debugFlags: DebugFlags = {
    testEditView: OFF,
    testLoadSave: OFF,

    testEditViewExport:  OFF,
    testEditViewImport:  OFF,
    testCopyModal:       OFF,
    debuUndoBuffer:      OFF,
    testChartSelectView: ON,

    testGameplay:      OFF,
    testGameplaySpeed: getSpeed(1),
    testPracticeMode:  OFF,
    testResultsView:   OFF,

    // testChart:         "Free bird ?",
    testChart:         "Rush YYZ",

    testFixDatabase: OFF,

    testSoundLab: ON,
    testSoundLabEditingKeyboardConfig: OFF,
    testSoundLabAllEffectRackEffects: OFF,
    testSoundLabEditKeyboard: "Main",
    testSoundLabEditPreset: "Metronome",

    testAsync: OFF,
    testAsyncALittle: OFF,

    testUnitTests: OFF,
};

export type FeatureFlags = {
}

export const featureFlags: FeatureFlags = {
};

// You're welcome
(window as any).debugFlags = debugFlags;
(window as any).featureFlags = featureFlags;

