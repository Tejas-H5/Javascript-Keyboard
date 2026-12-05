import { getCurrentPlaySettings, getDspInfo, initDspLoopInterface } from "dsp/dsp-loop-interface.ts";
import { el, im, ImCache, imdom, key } from "imcf";
import { debugFlags } from "./debug-flags.ts";
import { cleanupChartRepo, DataRepository, loadAllEffectRackPresets, loadChartMetadataList, initDataRepository, loadEffectRackPreset, createKeyboardConfigPreset, loadAllKeyboardConfigPresets, loadKeyboardConfig } from "./state/data-repository.ts";
import { getCurrentChart, newSequencerState, syncPlayback } from "./state/sequencer-state.ts";
import { NAME_OPERATION_COPY } from "./state/ui-state.ts";
import { assert } from "./utils/assert.ts";
import { BLOCK, imui } from "imcf/im-ui";
import { loadedValue, Loading, then, trackTask } from "./utils/async-utils.ts";
import { GlobalContext, imApp, imDiagnosticInfo, newGlobalContext, openChartUpdateModal, setCurrentChartMeta, setLoadSaveModalOpen, setViewChartSelect, setViewEditChart, setViewPlayCurrentChart, setViewSoundLab } from "./views/app.ts";

"use strict"

let globalContext: GlobalContext | undefined;

function onDspMessage() {
    if (!globalContext) return;

    const sequencer = globalContext.sequencer;
    const dspInfo   = getDspInfo();
    syncPlayback(sequencer, dspInfo);
}

function initGlobalContext() {
    const repo = initDataRepository();
    const dsp  = initDspLoopInterface(onDspMessage);
    const ctx = then((_, repo) => {
        // Our code only works after we've established a connection with our
        // IndexedDB instance, and the audio context has loaded.

        const newSequencer = newSequencerState();
        const ctx = newGlobalContext(repo, newSequencer);
        globalContext = ctx;
        return ctx;
    }, dsp, repo);

    const debugSetup = then(ctx => {
        let fix: Loading<any> = loadedValue(undefined);
        if (debugFlags.testFixDatabase) {
            fix = cleanupChartRepo(ctx.repo);
        }

        return then(() => {
            if (debugFlags.testSoundLab) {
                setViewSoundLab(ctx);

                if (debugFlags.testSoundLabEditKeyboard) {
                    const keyboards = loadAllKeyboardConfigPresets(ctx.repo);
                    return then(keyboards => {
                        const keyboardMeta = keyboards.find(k => k.name === debugFlags.testSoundLabEditKeyboard);
                        assert(!!keyboardMeta);
                        const keyboard = loadKeyboardConfig(ctx.repo, keyboardMeta);
                        return then(keyboard => {
                            assert(!!keyboard);
                            const settings = getCurrentPlaySettings();
                            settings.parameters.keyboardConfig = keyboard.data;

                            // The effect rack UI will handle the rest
                        }, keyboard);
                    }, keyboards);
                }
                return;
            }

            if (
                debugFlags.testEditView ||
                debugFlags.testGameplay ||
                debugFlags.testChartSelectView ||
                debugFlags.testCopyModal
            ) {
                const charts = loadChartMetadataList(ctx.repo);
                return then(charts => {
                    const meta = charts.find(c => c.name === debugFlags.testChart);
                    assert(!!meta);

                    const setMeta = setCurrentChartMeta(ctx, meta);
                    return then(() => {
                        const chart = getCurrentChart(ctx);

                        if (debugFlags.testEditView) {
                            setViewEditChart(ctx);
                            if (debugFlags.testLoadSave) {
                                setLoadSaveModalOpen(ctx);
                            }
                        } else if (debugFlags.testGameplay) {
                            setViewPlayCurrentChart(ctx);
                        } else if (debugFlags.testChartSelectView) {
                            setViewChartSelect(ctx);
                        }

                        if (debugFlags.testCopyModal) {
                            openChartUpdateModal(ctx, chart, NAME_OPERATION_COPY);
                        }
                    }, setMeta);
                }, charts);
            }
        }, fix);
    }, ctx);

    return trackTask("Initializing state", debugSetup);
}


function imMainInner(c: ImCache) {
    if (im.If(c) && globalContext) {
        globalContext.deltaTime = im.getDeltaTimeSeconds(c);

        const tryState = im.Try(c); try {
            const { err } = tryState;
            if (im.If(c) && !err) {
                imApp(c, globalContext); // imMainInnerInner. xd
            } else {
                im.IfElse(c);

                imui.Begin(c, BLOCK); {
                    imdom.ElBegin(c, el.H2); imdom.Str(c, "An error occured..."); imdom.ElEnd(c, el.H2);
                    imui.Begin(c, BLOCK); {
                        imdom.Str(c, err);
                    } imui.End(c);

                    if (im.If(c) && err instanceof Error && err.stack) {
                        imui.Begin(c, BLOCK); {
                            if (im.IsFirstRender(c)) {
                                imdom.setStyle(c, "fontFamily", "monospace");
                                imdom.setStyle(c, "whiteSpace", "pre");
                            }

                            imdom.Str(c, err.stack);
                        } imui.End(c);
                    } im.IfEnd(c);
                } imui.End(c);
            } im.IfEnd(c);

            imDiagnosticInfo(c, globalContext);
        } catch (err) {
            im.Catch(c, tryState, err);
            console.error("An error in the render loop:", err);
        } im.TryEnd(c, tryState);
    } else {
        im.IfElse(c);

        imui.Begin(c, BLOCK); imdom.Str(c, "Loading..."); imui.End(c);
    } im.IfEnd(c);
}

imui.init();

imdom.startAnimationLoop(document.body, imMainInner);

initGlobalContext();
